import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { AddressInfo } from "node:net";
import express from "express";
import cookieParser from "cookie-parser";
import { db } from "../src/lib/db";
import { hashPassword } from "../src/lib/auth/password";
import { authRouter } from "../src/routes/v1/auth.routes";
import {
  internRouter,
  internshipAdminRouter,
} from "../src/routes/v1/intern.routes";
import { errorHandler } from "../src/middleware/error";
import { guardInternWorkspace } from "../src/middleware/auth";

async function main() {
  const target = new URL(process.env.DATABASE_URL || "");
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.username, "internqa");
  assert.equal(process.env.INTERN_TEST_DATABASE, "isolated");
  process.env.SESSION_SECRET = randomBytes(48).toString("hex");
  const app = express();
  app.use(express.json(), cookieParser());
  app.use("/api/v1", guardInternWorkspace);
  app.use("/api/v1/auth", authRouter);
  app.use("/api/v1/intern", internRouter);
  app.use("/api/v1/admin/internships", internshipAdminRouter);
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const root =
    "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/v1/";
  const password = randomBytes(24).toString("hex");
  const passwordHash = await hashPassword(password);
  const org = await db.organization.create({
    data: { name: "Intern QA " + randomUUID() },
  });
  const account = async (roleName: string) => {
    const role = await db.role.upsert({
      where: { name: roleName },
      create: { name: roleName },
      update: {},
    });
    return db.user.create({
      data: {
        name: "QA",
        email: randomUUID() + "@example.invalid",
        passwordHash,
        organizationId: org.id,
        userRoles: { create: { roleId: role.id } },
      },
    });
  };
  function request(path: string, cookie = "", data?: object, method = "POST") {
    return fetch(root + path, {
      method: data ? method : "GET",
      headers: {
        "Content-Type": "application/json",
        accept: "application/json",
        cookie,
      },
      ...(data && { body: JSON.stringify(data) }),
    });
  }
  async function check(response: Promise<Response>, status: number) {
    const r = await response;
    assert.equal(
      r.status,
      status,
      new URL(r.url).pathname +
        " expected " +
        status +
        ", received " +
        r.status,
    );
    return r;
  }
  const login = async (email: string) =>
    (await check(request("auth/login", "", { email, password }), 200)).headers
      .getSetCookie()[0]
      .split(";")[0];
  try {
    const admin = await account("ADMIN"),
      student = await account("EMPLOYEE"),
      other = await account("USER");
    const staff = await login(admin.email);
    const prefix = "admin/internships/" + student.id;
    for (const u of [student, other])
      await check(
        request("admin/internships", staff, {
          email: u.email,
          track: "Engineering",
          startsAt: "2020-01-01",
          endsAt: "2050-12-31",
        }),
        201,
      );
    const cookie = await login(student.email),
      outsider = await login(other.email);
    await check(request("intern/dashboard"), 401);
    await check(request("admin/internships", cookie), 403);
    assert.equal(
      (await (await check(request("auth/session", cookie), 200)).json())
        .dashboardUrl,
      "/intern/dashboard",
    );
    const ids: string[] = [];
    for (let i = 1; i <= 4; i++)
      ids.push(
        (
          await (
            await check(
              request(prefix + "/tasks", staff, {
                title: "Task " + i,
                brief: "Submit your work",
              }),
              201,
            )
          ).json()
        ).id,
      );
    const work = { url: "https://github.com/example/demo" };
    const submit = (i: number) =>
      request("intern/tasks/" + ids[i] + "/submissions", cookie, work);
    const review = (id: string, status = "VERIFIED") =>
      request(prefix + "/submissions/" + id + "/review", staff, {
        status,
        feedback: "Reviewed evidence",
      });
    await check(request("intern/tasks/" + ids[0], outsider), 404);
    await check(submit(1), 409);
    const attempt = await (await check(submit(0), 201)).json();
    await check(submit(1), 409);
    await check(review(attempt.id, "CHANGES_REQUESTED"), 200);
    const revised = await (await check(submit(0), 201)).json();
    const decisions = await Promise.all([
      review(revised.id),
      review(revised.id),
    ]);
    assert.deepEqual(decisions.map((d) => d.status).sort(), [200, 409]);
    const second = await (await check(submit(1), 201)).json();
    await check(review(second.id), 200);
    await check(submit(2), 409);
    const gate = "intern/tasks/" + ids[2] + "/proof";
    await check(
      request(gate, cookie, { channel: "OUTREACH", notes: "short" }),
      400,
    );
    const evidence = await (
      await check(
        request(gate, cookie, {
          channel: "OUTREACH",
          notes:
            "Prepared a private summary of a consent-based outreach activity.",
        }),
        201,
      )
    ).json();
    await check(submit(2), 409);
    await check(review(evidence.id), 200);
    await check(
      request("intern/tasks/" + ids[2] + "/submissions", cookie, {
        url: "https://example.org/project",
      }),
      400,
    );
    await check(submit(3), 409);
    for (const i of [2, 3])
      await check(review((await (await check(submit(i), 201)).json()).id), 200);
    await check(
      request("intern/attendance", cookie, { action: "check-in" }),
      200,
    );
    await check(
      request("intern/attendance", cookie, { action: "check-in" }),
      409,
    );
    await check(
      request("intern/attendance", cookie, { action: "check-out" }),
      200,
    );
    const report = {
      date: "2025-10-22",
      summary: "Daily review",
      workPerformed: "Reviewed curriculum",
      hoursWorked: 2,
    };
    await check(request("intern/work-reports", cookie, report), 201);
    await check(request("intern/work-reports", cookie, report), 409);
    await check(
      request(
        "intern/profile",
        cookie,
        { headline: "Engineer", bio: "Engineering internship" },
        "PATCH",
      ),
      200,
    );
    await check(request(prefix + "/complete", staff, {}), 200);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const reply = await check(
        request("intern/profile", cookie, {}, method),
        403,
      );
      assert.equal(
        (await reply.json()).message,
        "Your internship is completed",
      );
    }
    const mobileWrite = await check(request("mobile/work-reports", cookie, {}), 403);
    assert.equal((await mobileWrite.json()).message, "Your internship is completed");
    const completed = await login(student.email);
    for (const path of [
      "auth/session",
      "intern/dashboard",
      "intern/tasks",
      "intern/attendance",
      "intern/work-reports",
      "intern/profile",
    ])
      await check(request(path, completed), 200);
    await check(request("auth/logout", completed, {}), 200);
    await check(request("intern/dashboard", completed), 401);
    console.log(
      "PASS: login, role and ownership, sequential reviews, concurrent review, Task 3 proof, attendance, reports, profile, completion and logout.",
    );
  } finally {
    server.close();
    await db.$disconnect();
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : "Test failed");
  process.exitCode = 1;
});
