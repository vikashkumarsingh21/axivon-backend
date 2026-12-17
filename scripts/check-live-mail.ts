import { config as loadEnvironment } from "dotenv";
import { randomUUID } from "node:crypto";
import { getEmailConfig, isOutboundEmailConfigured } from "../src/lib/email/config";
import { deliverEmailMessage, verifyEmailTransport } from "../src/lib/email/transport";
import { renderEmailTemplate } from "../src/lib/email/templates";

loadEnvironment({ quiet: true });
const inbox = "info@axivontech.in";

async function checkMail() {
  const config = getEmailConfig();
  if (!isOutboundEmailConfigured()) {
    console.error((await verifyEmailTransport()).message);
    process.exitCode = 2;
    return;
  }
  // This command never sends to a customer or an arbitrary CLI address.
  if (config.senderEmail.toLowerCase() !== inbox ||
      (config.emailMode !== "production" && config.testRecipient.toLowerCase() !== inbox)) {
    console.error("Use the company sender and company test inbox for this check.");
    process.exitCode = 2;
    return;
  }
  const message = renderEmailTemplate("MAIL_DIAGNOSTIC", {
    title: "Axivon email delivery check",
    message: "This is a delivery check for the Axivon website. No action is needed. Sent " + new Date().toISOString(),
  });
  const result = await deliverEmailMessage({ ...message, to: inbox, eventKey: randomUUID() });
  if (!result.success) {
    console.error(result.error);
    process.exitCode = 1;
    return;
  }
  console.log("Provider accepted the message via " + result.provider + ".");
  if (result.provider === "resend" && result.messageId && config.resendApiKey) {
    for (let i = 0; i < 6; i++) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      const response = await fetch("https://api.resend.com/emails/" + encodeURIComponent(result.messageId), {
        headers: { Authorization: "Bearer " + config.resendApiKey }, redirect: "error", signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) break;
      const { last_event } = await response.json() as { last_event?: string };
      if (["delivered", "opened", "clicked"].includes(last_event || "")) {
        console.log("Resend confirmed delivery to the receiving mail server.");
        return;
      }
      if (["bounced", "failed", "suppressed", "complained"].includes(last_event || "")) {
        console.error("Delivery failed. Review the provider event in the dashboard.");
        process.exitCode = 1;
        return;
      }
    }
  }
  console.warn("Accepted only. Check the company inbox and provider activity before sending again.");
  process.exitCode = 3;
}

checkMail().catch(() => {
  console.error("Could not verify delivery. Check the provider activity before retrying.");
  process.exitCode = 1;
});
