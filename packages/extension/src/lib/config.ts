/**
 * Where reports go, and where the office is. The build can point reports at a
 * local Supabase for tests (scripts/build.mjs, BUG_REPORT_API), and a test
 * build at another office port (BUG_REPORT_OFFICE); the key is the project's
 * public one.
 */

declare const __BUG_REPORT_API__: string | undefined;
declare const __OFFICE_URL__: string | undefined;

export const SUPABASE_URL = 'https://hxqmsyucmccdohamoapl.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_HyfyiCgurstcgpkzADqXsA_y6uk9M-e';
export const BUG_REPORT_API = typeof __BUG_REPORT_API__ === 'string' && __BUG_REPORT_API__ ? __BUG_REPORT_API__ : `${SUPABASE_URL}/functions/v1/bug-report`;
/** The desktop app's office on this computer, which lends its sign-in for uploads (issue #699). */
export const OFFICE_URL = typeof __OFFICE_URL__ === 'string' && __OFFICE_URL__ ? __OFFICE_URL__ : 'http://127.0.0.1:4317';
