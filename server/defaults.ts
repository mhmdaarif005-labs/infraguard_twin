// Keep the server default aligned with the client UI.
// Override with DEFAULT_GMAIL_RECIPIENT if you deploy a different default.
export const DEFAULT_GMAIL_RECIPIENT =
  process.env.DEFAULT_GMAIL_RECIPIENT?.trim() || '23ec066@drngpit.ac.in';