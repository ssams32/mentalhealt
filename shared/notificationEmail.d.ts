export const INVALID_NOTIFICATION_EMAIL_MESSAGE: string;

export type NotificationEmailValidationResult =
    | { ok: true; email: string; error?: never }
    | { ok: false; error: string; email?: never };

export function validateNotificationEmail(value: unknown): NotificationEmailValidationResult;
