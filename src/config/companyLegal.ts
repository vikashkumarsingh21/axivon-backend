import { CONTACT_CONFIG } from "./contact";
/**
 * AXIVON TECHNOLOGIES — Centralized Legal & Regulatory Metadata
 * Single Source of Truth for Service Agreements, Invoices, Contracts, and Compliance.
 */

export interface CompanyLegalConfig {
  companyName: string;
  tradeName: string;
  msmeUdyamNumber: string;
  registeredAddress: {
    line1: string;
    area: string;
    locality: string;
    district: string;
    state: string;
    pincode: string;
    country: string;
    fullFormatted: string;
  };
  website: string;
  email: string;
  billingEmail: string;
  phone: string;
  authorizedSignatory: {
    name: string;
    designation: string;
    fullTitle: string;
    signaturePath: string;
    sealPath: string;
  };
  jurisdiction: {
    city: string;
    state: string;
    country: string;
    courts: string;
  };
}

export const COMPANY_LEGAL: CompanyLegalConfig = {
  companyName: "AXIVON TECHNOLOGIES",
  tradeName: "AXIVON TECHNOLOGIES",
  msmeUdyamNumber: "UDYAM-BR-37-0082493",
  registeredAddress: {
    line1: "0258, Repura Main Highway",
    area: "Repura",
    locality: "Lalganj",
    district: "District Vaishali",
    state: "Bihar",
    pincode: "844121",
    country: "India",
    fullFormatted: "0258, Repura Main Highway, Repura, Lalganj, District Vaishali, Bihar – 844121, India",
  },
  website: "https://axivontech.in",
  email: CONTACT_CONFIG.email,
  billingEmail: CONTACT_CONFIG.email,
  phone: "+91 9473263768",
  authorizedSignatory: {
    name: "Vikas Kumar",
    designation: "Founder & CEO",
    fullTitle: "Vikas Kumar (Founder & CEO, Axivon Technologies)",
    signaturePath: "public/assets/legal/founder-signature.png",
    sealPath: "public/assets/legal/company-seal.png",
  },
  jurisdiction: {
    city: "Vaishali / Patna",
    state: "Bihar",
    country: "India",
    courts: "Courts of Vaishali / Patna, Bihar, India",
  },
};
