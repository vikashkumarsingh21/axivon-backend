import { SITE_FACTS } from "./siteFacts";
import { SITE_URL, SITE_NAME, DEFAULT_TITLE, DEFAULT_DESCRIPTION, DEFAULT_OG_IMAGE } from "@/lib/seo/config";

export const siteConfig = {
  name: SITE_NAME,
  url: SITE_URL,
  description: DEFAULT_DESCRIPTION,
  ogImage: DEFAULT_OG_IMAGE,
  facts: SITE_FACTS,
};

export { SITE_FACTS };
export default siteConfig;
