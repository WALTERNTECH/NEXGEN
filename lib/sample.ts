import type { Category } from "./config";
import type { RenderLead } from "./render";

/** Made-up details used for test emails — a test never uses a real lead. */
export const SAMPLE: Record<Category, RenderLead> = {
  tax: {
    company_name: "Sample Test Company LLC", category: "tax", source: "test", founder_full_name: "Jane Sample", founder_first_name: "Jane", founder_last_name: "Sample",
    founder_title: "Owner", debt_amount: 50000, tax_debt: 50000, filing_date: new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10),
    creditor_summary: "Florida Department of Revenue", court_name: "Florida Department of Revenue", biz_city: "Miami", biz_state: "FL", biz_address: "100 Sample St, Miami, FL",
  },
  debt: {
    company_name: "Sample Test Company LLC", category: "debt", source: "courtlistener", founder_full_name: "Jane Sample", founder_first_name: "Jane", founder_last_name: "Sample",
    founder_title: "Owner", debt_amount: 50000, filing_date: new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10), case_number: "1:26-cv-00000",
    court_name: "District Court, S.D. Florida", creditor_summary: "Sample Capital Funding LLC", judge: "Judge Sample", biz_city: "Miami", biz_state: "FL",
  },
  court: {
    company_name: "Sample Test Company LLC", category: "court", source: "courtlistener", founder_full_name: "Jane Sample", founder_first_name: "Jane", founder_last_name: "Sample",
    founder_title: "Owner", debt_amount: 50000, tax_debt: 5000, secured_debt: 30000, unsecured_debt: 20000, distress_type: "Chapter 11",
    filing_date: new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10), case_number: "26-00000", court_name: "United States Bankruptcy Court, S.D. Florida",
    judge: "Judge Sample", trustee: "Trustee Sample", biz_city: "Miami", biz_state: "FL",
  },
};
