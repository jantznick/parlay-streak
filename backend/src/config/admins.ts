/** Who is an admin: ADMIN_EMAILS, a list with commas */
export const adminEmails = (): string[] =>
  (process.env.ADMIN_EMAILS ?? '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean);

export const isAdminEmail = (email: string): boolean => adminEmails().includes(email.toLowerCase());
