import test from "node:test";
import assert from "node:assert/strict";
import { getEmailConfig, isOutboundEmailConfigured } from "../src/lib/email/config";
import { deliverEmailMessage, verifyEmailTransport } from "../src/lib/email/transport";
import { sendTransactionalEmail, EmailService } from "../src/lib/email/service";
import { JobRunner } from "../src/lib/jobs/runner";
import { renderEmailTemplate } from "../src/lib/email/templates";

const recipient = "recipient@example.com";
const mail = { to: recipient, templateKey: "GENERAL_NOTIFICATION", variables: { title: "Test", message: "Example" } };

test("Email checks, delivery state and bounded job retries", async t => {
  const env = { ...process.env };
  const wire = globalThis.fetch;
  const previous = globalThis.prismaGlobal;
  const calls: { body: any; headers: Headers; url: string }[] = [];
  let httpStatus = 200;
  const jobs: any[] = [];
  const logs: any[] = [];
  t.after(() => {
    process.env = env;
    globalThis.fetch = wire;
    globalThis.prismaGlobal = previous;
    Reflect.deleteProperty(globalThis, "WebSocketPair");
  });
  Object.assign(globalThis, { WebSocketPair: class {} });
  for (const name of ["EMAIL_WEBHOOK_URL", "RESEND_API_KEY", "BREVO_API_KEY", "EMAIL_TEST_MODE"]) delete process.env[name];
  Object.assign(process.env, {
    EMAIL_PROVIDER: "gmail-smtp", EMAIL_MODE: "production", SMTP_USER: recipient,
    SMTP_APP_PASSWORD: "stub", EMAIL_TEST_RECIPIENT: "quality@example.com",
  });
  globalThis.fetch = async (url, init) => {
    calls.push({ body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers), url: String(url) });
    return Response.json(
      httpStatus >= 400
        ? { message: `Domain restricted with key Bearer re_secret_987654321` }
        : { id: "stub", messageId: "stub" },
      { status: httpStatus }
    );
  };
  globalThis.prismaGlobal = {
    emailLog: {
      findFirst: async ({ where }: any) => logs.find(l => l.status === "SENT" && l.metadata.idempotencyKey === where.metadata.equals),
      create: async ({ data }: any) => { logs.push(data); return { ...data, id: "log" }; },
    },
    backgroundJob: {
      create: async ({ data }: any) => { jobs.push({ ...data, id: String(jobs.length), attempts: 0, maxAttempts: 3, createdAt: new Date() }); },
      findMany: async () => jobs.filter(j => j.status === "PENDING").map(j => ({ ...j })),
      updateMany: async ({ where }: any) => {
        const job = jobs.find(j => j.id === where.id && j.status === "PENDING" && j.attempts === where.attempts);
        if (!job) return { count: 0 };
        job.attempts++; job.status = "PROCESSING"; return { count: 1 };
      },
      update: async ({ where, data }: any) => Object.assign(jobs.find(j => j.id === where.id), data),
    },
  } as any;

  assert.equal(isOutboundEmailConfigured(), false);
  assert.equal((await verifyEmailTransport()).verified, false);
  await assert.rejects(EmailService.send(mail));
  assert.equal(calls.length, 0);

  process.env.RESEND_API_KEY = "stub";
  assert.equal(getEmailConfig().provider, "resend");
  assert.equal((await verifyEmailTransport()).verified, false);
  process.env.EMAIL_MODE = "test";
  const testLog = await sendTransactionalEmail({ ...mail, eventKey: "same-event" });
  assert.equal(testLog?.status, "TEST");
  assert.deepEqual(calls.at(-1)?.body.to, ["quality@example.com"]);
  await sendTransactionalEmail({ ...mail, templateKey: "PASSWORD_RESET" });
  assert.equal(calls.length, 1);
  process.env.EMAIL_MODE = "production";
  const options = { ...mail, eventKey: "same-event", metadata: { type: "SECURITY_PASSWORD_CHANGED" } };
  await sendTransactionalEmail(options);
  await sendTransactionalEmail(options);
  assert.equal(calls.length, 2);
  assert.equal(logs.at(-1).type, null);
  assert.equal(logs.at(-1).status, "SENT");
  assert.deepEqual(calls.at(-1)?.body.to, [recipient]);

  httpStatus = 403;
  await sendTransactionalEmail(mail);
  assert.equal(logs.at(-1).status, "FAILED");
  assert.ok(
    logs.at(-1).error.includes("403") &&
      logs.at(-1).error.includes("Domain restricted") &&
      !logs.at(-1).error.includes("re_secret_987654321")
  );
  assert.equal(jobs.length, 0);

  httpStatus = 429;
  await sendTransactionalEmail({ ...mail, templateKey: "PASSWORD_RESET", variables: { resetLink: "example" } });
  await sendTransactionalEmail({ ...mail, attachments: [{ filename: "sample.pdf", contentBase64: "YWJj" }] });
  assert.equal(jobs.length, 0);
  await sendTransactionalEmail(mail);
  const first = calls.at(-1)?.headers.get("Idempotency-Key");
  assert.ok(first);
  assert.equal(jobs.length, 1);
  await Promise.all([JobRunner.processPending(true), JobRunner.processPending(true)]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].attempts, 1);
  assert.equal(jobs[0].status, "PENDING");
  assert.equal(calls.at(-1)?.headers.get("Idempotency-Key"), first);
  httpStatus = 200;
  await JobRunner.processPending(true);
  assert.equal(jobs[0].status, "COMPLETED");
  assert.equal(jobs[0].error, null);
  httpStatus = 503;
  await sendTransactionalEmail(mail);
  for (let i = 0; i < 4; i++) await JobRunner.processPending(true);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].attempts, 3);
  assert.equal(jobs[1].status, "FAILED");

  process.env.EMAIL_PROVIDER = "brevo";
  process.env.BREVO_API_KEY = "stub";
  httpStatus = 201;
  const result = await deliverEmailMessage({
    to: recipient, subject: "Test", html: "Test", attachments: [{ filename: "file.pdf", contentBase64: "YWJj" }],
  });
  assert.equal(result.provider, "brevo");
  assert.deepEqual(calls.at(-1)?.body.attachment, [{ name: "file.pdf", content: "YWJj" }]);
  for (const key of ["CLIENT_ACCOUNT_CREATION", "GENERAL_NOTIFICATION", "PASSWORD_RESET", "INTERNSHIP_OFFER_LETTER"]) {
    const parts = renderEmailTemplate(key, { name: "Recipient", activationLink: "https://example.com/activate" });
    assert.ok(!/Repura|844121|Registered Address/i.test(parts.html + parts.text));
    if (key === "CLIENT_ACCOUNT_CREATION") assert.ok(parts.html.includes("https://example.com/activate"));
  }
});
