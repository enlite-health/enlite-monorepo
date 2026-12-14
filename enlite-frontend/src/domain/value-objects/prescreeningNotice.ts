/**
 * Version → text of the assessment notice (T615). The service owns the CURRENT version (`noticeVersion` in the view);
 * the front only maps a version to its i18n bucket. A version without a bucket here = the app is outdated (`update`
 * phase): never guess a text and never reload the same one in a loop.
 * Changing a word of a text without a new version is blocked by `prescreeningNoticeText.i18n.test.ts` (hash per version).
 */
export const NOTICE_TEXT_KEY: Readonly<Record<string, string>> = {
  'aviso-1': 'prescreening.notice.versions.aviso1',
};

export const noticeTextKey = (version: string | null | undefined): string | null =>
  version != null && Object.prototype.hasOwnProperty.call(NOTICE_TEXT_KEY, version) ? NOTICE_TEXT_KEY[version] : null;
