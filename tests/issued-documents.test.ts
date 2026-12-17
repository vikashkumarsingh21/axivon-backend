import { test } from "node:test";
import { PDFParse } from "pdf-parse";
import { createServer } from "node:http";
import assert from "node:assert/strict";
async function pdfText(data: Buffer) {
    const parser = new PDFParse({ data: Uint8Array.from(data) });
    try {
        const doc = await parser.getText();
        assert.ok(doc.text.includes("Vikas Kumar") && doc.text.includes("Founder & CEO"));
        assert.ok(!/Registered Office|Reg\. Office|Main Highway|844121/i.test(doc.text));
        return doc.text;
    }
    finally {
        await parser.destroy();
    }
}
// The test process uses only loopback HTTP, a mock mail provider and in-memory records.
test("Admin, applicant and CRM documents match the copies sent and stored", async (t) => {
    process.env.NODE_ENV = "test";
    process.env.EMAIL_MODE = "live";
    process.env.EMAIL_PROVIDER = "resend";
    process.env.EMAIL_FROM = "info@axivontech.in";
    process.env.RESEND_API_KEY = "mock";
    process.env.EMAIL_TEST_MODE = "false";
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    delete process.env.STRIPE_SECRET_KEY;
    const client = { fullName: "Example Client", id: "client", email: "client@example.com", phone: "", companyName: "Demo", gstNumber: null };
    const project = { id: "project", clientId: client.id, client, title: "Client portal", serviceType: "WEB_APP", currency: "INR", quotedAmount: 8000,
        brokerProfile: { user: { name: "Partner", email: "partner@example.com", status: "ACTIVE" } },
        milestones: [{ title: "Delivery review", paymentAmount: 7000, paymentPercentage: null, targetDate: null }] };
    let contract: any;
    let offer: any;
    const messages: any[] = [];
    const vault = new Map();
    const http = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        if (url !== "https://api.resend.com/emails")
            throw Error("unexpected external request");
        messages.push(JSON.parse(init?.body as string));
        return Response.json({ id: "mock-message" });
    };
    globalThis.prismaGlobal = {
        lead: { findUnique: async () => ({ id: "lead", name: client.fullName, email: client.email, source: "BROKER", brokerProfileId: "source", convertedDirectProjectId: project.id, serviceInterest: "Web" }), update: async ({ data }: any) => data },
        client: { findFirst: async () => client, update: async () => client },
        commission: { findFirst: async () => null, create: async ({ data }: any) => data },
        $transaction: async (fn: any) => fn((globalThis as any).prismaGlobal),
        auditLog: { create: async () => ({}) },
        paymentRequest: { create: async ({ data }: any) => data, findFirst: async () => ({ id: "existing" }) },
        project: { findFirst: async () => project, findUniqueOrThrow: async () => project, findUnique: async () => project, update: async ({ data }: any) => Object.assign(project, data) },
        user: { findUnique: async () => null },
        contract: {
            create: async ({ data, include }: any) => { contract = { ...data, updatedAt: new Date(), createdAt: new Date(), pdfVaultKey: null }; return include ? { ...contract, project } : { ...contract }; },
            findFirst: async ({ where }: any) => where.signToken === contract.signToken ? { ...contract, project } : null,
            findUnique: async () => ({ ...contract, project }),
            updateMany: async ({ data, where }: any) => { Object.assign(contract, data); return { count: 1 }; },
        },
        careerApplication: { findUnique: async () => ({ email: "candidate@example.com", fullName: "Demo Applicant", job: { employmentType: "Full-Time", department: "Design", workArrangement: "Hybrid" } }), update: async () => ({}) },
        offerLetterIssuance: {
            upsert: async ({ create }: any) => { offer = { id: "issued", ...create, createdAt: new Date() }; return { ...offer }; },
            update: async ({ data }: any) => Object.assign(offer, data),
            updateMany: async ({ data }: any) => { Object.assign(offer, data); return { count: 1 }; },
            findFirst: async () => offer,
        },
        employeeCertificate: { findUnique: async () => null },
        emailLog: { create: async ({ data }: any) => data, findFirst: async () => null },
    } as any;
    const bucket = { put: async (key: string, bytes: Uint8Array) => vault.set(key, Buffer.from(bytes)), get: async (key: string) => vault.has(key) ? { arrayBuffer: async () => Uint8Array.from(vault.get(key)).buffer } : null };
    const { app } = await import("../src/app");
    const { runWithVaultBucket } = await import("../src/lib/storage/vault");
    const server = createServer((req, res) => { void runWithVaultBucket(bucket as any, async () => app(req, res)); });
    t.after(() => { server.close(); globalThis.fetch = http; globalThis.prismaGlobal = undefined; });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + (server.address() as any).port;
    const headers = { "Content-Type": "application/json", "x-user-id": "sample-admin", "x-user-role": "ADMIN" };
    async function post(path: string, body: any) {
        const res = await http(base + "/api/v1/admin/" + path, { method: "POST", headers, body: JSON.stringify(body) });
        assert.ok(res.ok, "POST " + path + " HTTP " + res.status);
        return res;
    }
    // Direct client agreement and protected downloads.
    await post("clients/client/contracts", { projectId: project.id, scope: "Exact scope from form", paymentTerms: "Balance due at handover", currency: "INR", amount: "14000", advanceAmount: 7000, startDate: "2026-12-05", dueDate: "2026-12-31" });
    const sent = await (await post("contracts/" + contract.id + "/send", {})).json();
    assert.equal(sent.emailSent, true);
    assert.equal(sent.brokerEmailSent, true);
    assert.equal(messages.length, 2);
    assert.equal(messages[0].to[0], client.email);
    assert.equal(messages[1].to[0], "partner@example.com");
    assert.ok(messages[0].html.includes("http://localhost:3000/contracts/"));
    assert.ok(!JSON.stringify(messages[1]).includes(contract.signToken));
    const bytes = Buffer.from(messages[0].attachments[0].content, "base64");
    assert.ok(bytes.equals(Buffer.from(messages[1].attachments[0].content, "base64")));
    for (const endpoint of ["/public/contracts/" + contract.id + "/pdf?token=" + contract.signToken, "/vault/contracts/" + contract.id + "/pdf"]) {
        const pdf = await http(base + "/api/v1" + endpoint, { headers });
        assert.equal(pdf.status, 200);
        assert.ok(bytes.equals(Buffer.from(await pdf.arrayBuffer())));
    }
    const agreement = await pdfText(bytes);
    for (const term of ["Exact scope from form", "Balance due at handover", "14,000", "7,000", "Delivery review"])
        assert.ok(agreement.includes(term), term);
    // Career portal preview, emailed offer and authenticated file.
    const item = { applicationId: "app", candidateName: "Demo Applicant", candidateEmail: "candidate@example.com", designation: "Product Designer", startDate: "2027-01-10", endDate: "2027-05-10", issueDate: "2026-12-15", workMode: "", stipend: "INR 30,000 per month" };
    const preview = await post("internships/offer-letters/preview", item);
    const previewText = await pdfText(Buffer.from(await preview.arrayBuffer()));
    const result = await (await post("internships/offer-letters/send", { items: [item] })).json();
    assert.equal(result.results[0].status, "SENT");
    assert.ok(!messages[2].subject.includes("Internship"));
    const file = await http(base + result.results[0].pdfUrl + "?download=1", { headers });
    assert.ok(file.headers.get("content-disposition")?.includes("attachment"));
    const issued = Buffer.from(await file.arrayBuffer());
    assert.ok(issued.equals(Buffer.from(messages[2].attachments[0].content, "base64")));
    assert.ok(previewText === await pdfText(issued));
    for (const term of ["Demo Applicant", "30,000", "Hybrid", "Design"])
        assert.ok(previewText.includes(term), term);
    // Qualifying a lead must not disclose the signing link to the broker.
    const deal = { projectTitle: "Web booking", scope: "Demo scope from lead", timeline: "4 weeks", totalCost: 40000, advanceAmount: 12000, paymentTerms: "Due on delivery", expectedCompletionDate: "2027-05-10" };
    const qualify = () => http(base + "/api/v1/crm/leads/lead/qualify-and-send", { method: "POST", headers, body: JSON.stringify(deal) });
    const response = await qualify();
    assert.equal(response.status, 200);
    const result2 = await response.json();
    assert.ok(result2.emailSent && result2.brokerEmailSent);
    assert.equal(messages.length, 5);
    assert.ok(messages[3].attachments[0].content === messages[4].attachments[0].content);
    assert.ok(!JSON.stringify(messages[4]).includes(contract.signToken));
    assert.equal(contract.documentData.timeline, "4 weeks");
    assert.equal(contract.documentData.paymentTerms, "Due on delivery");
    assert.equal(contract.advanceAmount, 12000);
    const terms = await pdfText(Buffer.from(messages[3].attachments[0].content, "base64"));
    for (const term of ["4 weeks", "40,000", "12,000", "28,000", "Due on delivery", "Demo scope from lead"])
        assert.ok(terms.includes(term), term);
    Object.assign(project, { brokerProfileId: "other" });
    assert.equal((await qualify()).status, 409);
    assert.equal(messages.length, 5);
    // Execution keeps a separate copy for the recorded client.
    const review = base + "/api/v1/contract-review/" + contract.signToken;
    const sign = await http(review, { method: "POST", headers, body: JSON.stringify({ signerName: "Sample Signatory", signerEmail: "representative@example.com", termsAccepted: true }) });
    assert.equal(sign.status, 200);
    const signed = await http(review + "/signed");
    assert.equal(signed.status, 200);
    const signedDoc = Buffer.from(await signed.arrayBuffer());
    const clientMessage = messages.slice(5).find(m => m.to[0] === client.email);
    assert.ok(signedDoc.equals(Buffer.from(clientMessage.attachments[0].content, "base64")));
    assert.ok(!messages.slice(5).some(m => m.to[0] === "representative@example.com" && m.attachments?.length));
    const executed = await pdfText(signedDoc);
    assert.ok(executed.includes("Signed on") && executed.includes("Sample Signatory"));
    // A saved public form must initiate both the receipt and the internal notification.
    const database = globalThis.prismaGlobal as any;
    database.$queryRaw = async () => [{ count: 1, expiresAt: new Date(Date.now() + 10000) }];
    database.businessPartnerApplication = {
        findFirst: async () => null, create: async ({data}: any) => ({ id: "partner-id", ...data }),
    };
    database.careerApplication.create = async ({data}: any) => ({ id: "job-id", ...data });
    process.env.EMAIL_INTERNAL_NOTIFICATION_TO = "office@example.com";
    const submit = (path: string, fields: object) => http(base + "/api/v1/public/" + path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields),
    });
    const partner = await submit("business-partner/applications", {
        fullName: "Example Partner", email: "newpartner@example.com", phone: "1000000000",
        country: "India", city: "Patna", occupation: "Consultant",
    });
    assert.equal(partner.status, 201);
    assert.ok((await partner.json()).emailSent);
    const receipt = messages.find(message => message.to[0] === "newpartner@example.com");
    assert.ok(receipt.html.includes("/business-partner/applications/verify?"));
    assert.ok(receipt.text.includes("/business-partner/applications/verify?"));
    const application = await submit("careers", {
        fullName: "Sample Candidate", email: "apply@example.com", position: "Developer",
        resumeUrl: "https://drive.google.com/file/d/example/view",
    });
    assert.equal(application.status, 201);
    for (let n=0; n<25 && !messages.some(message => message.to[0] === "apply@example.com"); n++) {
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(messages.some(message => message.to[0] === "apply@example.com"));
    const internal = messages.filter(message => message.to[0] === "office@example.com");
    assert.equal(internal.length, 2);
    assert.ok(internal.every(message => !message.html.includes("/applications/verify?")));
});
