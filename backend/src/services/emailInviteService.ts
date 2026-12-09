export interface FriendInviteEmailPayload {
  toEmail: string;
  inviterName: string;
  inviterEmail: string;
  signupUrl: string;
}

export interface EmailInviteService {
  sendFriendInvite(payload: FriendInviteEmailPayload): Promise<{
    dispatched: boolean;
    provider: string;
  }>;
}

/**
 * Mocked email dispatcher for friend invitations.
 * Replace with an SMTP (nodemailer) or transactional email provider (SES/SendGrid/Postmark)
 * once mail credentials are configured.
 */
export class MockEmailInviteService implements EmailInviteService {
  constructor(
    private readonly logger: { info: (obj: Record<string, unknown>, msg: string) => void },
  ) {}

  async sendFriendInvite(
    payload: FriendInviteEmailPayload,
  ): Promise<{ dispatched: boolean; provider: string }> {
    this.logger.info(
      {
        provider: 'mock-smtp',
        to: payload.toEmail,
        inviterName: payload.inviterName,
        inviterEmail: payload.inviterEmail,
        subject: `${payload.inviterName} invited you to join Tracking`,
        signupUrl: payload.signupUrl,
      },
      '[MOCK EMAIL] Friend invitation email queued (connect SMTP/mail service later)',
    );
    return { dispatched: true, provider: 'mock-smtp' };
  }
}
