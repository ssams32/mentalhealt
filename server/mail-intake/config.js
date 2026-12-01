const REQUIRED_SECRETS = ['MAIL_IMAP_USER', 'MAIL_IMAP_PASSWORD'];

/**
 * Mail intake settings, read only from the environment (NAS docker-compose or Docker secrets).
 * The password never leaves this object except to the IMAP client; use publicView() for responses.
 */
export function loadMailIntakeConfig(env = process.env) {
    const requested = env.MAIL_INTAKE_ENABLED === 'true';
    const missing = requested ? REQUIRED_SECRETS.filter(name => !env[name]?.trim()) : [];
    const config = {
        requested,
        missing,
        enabled: requested && missing.length === 0,
        host: 'imap.gmail.com',
        port: 993,
        user: env.MAIL_IMAP_USER?.trim() || '',
        password: env.MAIL_IMAP_PASSWORD || '',
        mailbox: env.MAIL_IMAP_MAILBOX?.trim() || '의뢰서',
        intervalMs: 5 * 60 * 1000,
    };
    return {
        ...config,
        publicView: () => ({
            requested: config.requested,
            enabled: config.enabled,
            missing: config.missing,
            host: config.host,
            mailbox: config.mailbox,
            userConfigured: Boolean(config.user),
            intervalMinutes: config.intervalMs / 60000,
        }),
    };
}
