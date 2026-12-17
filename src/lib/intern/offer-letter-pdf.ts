import { createPaper, displayDate, pine } from "../pdf/paper";

export { registerOfferFonts } from "../pdf/paper";

export interface OfferLetterData {
  referenceNumber: string;
  issueDate: string;
  candidateName: string;
  candidateEmail: string;
  designation: string;
  startDate: string;
  endDate: string;
  duration?: string;
  reportingTo?: string;
  workMode?: string;
  stipend?: string;
  applicationId?: string;
  department?: string;
  isInternship?: boolean;
}

export async function generateOfferLetterPdfBuffer(data: OfferLetterData): Promise<Buffer> {
  const internship = data.isInternship !== false;
  const title = internship ? "Internship offer letter" : "Offer letter";
  const paper = await createPaper(title, data.referenceNumber, data.issueDate);
  const role = data.designation.trim();
  const position = internship && !/\bintern(ship)?\b/i.test(role) ? role + " Intern" : role;

  paper.text(title, 25, 10, paper.bold);
  paper.text(position, 14, 14, paper.bold, pine);
  paper.text("OFFERED TO", 8, 17, paper.bold, pine);
  paper.text(data.candidateName, 11.5, 0);
  paper.text(data.candidateEmail, 10, 11);
  paper.text(`Dear ${data.candidateName},`, 11, 4);
  paper.text(`We are pleased to offer you the position of ${position} at Axivon Technologies. Your joining details and the terms of this offer are set out below.`);
  paper.row("Start date", displayDate(data.startDate));
  paper.row("End date", displayDate(data.endDate));
  if (data.duration?.trim()) paper.row("Duration", data.duration);
  if (data.department) paper.row("Department", data.department);
  if (data.reportingTo) paper.row("Reporting to", data.reportingTo);
  if (data.workMode) paper.row("Work mode", data.workMode);
  if (data.stipend) paper.row(internship ? "Stipend / terms" : "Compensation", data.stipend);
  paper.space(10);
  paper.reserve(213);
  paper.section("Joining and acceptance");
  paper.text("This offer is subject to accurate application details and completion of joining formalities. Please follow company policies and keep project and client information confidential.", 10.5, 5);
  paper.text("To accept, reply to the email that accompanied this letter and confirm your start date.", 10.5, 14);
  paper.sign();
  return paper.finish();
}
