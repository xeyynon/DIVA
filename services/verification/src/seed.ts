// Demo partners. Sample keys and secrets for local runs only; nothing here is a real credential.
import { sql } from 'drizzle-orm';
import type { Db } from '@diva/platform';
import { partners } from './db/schema';
import { hashApiKey } from './domain/partner-policy';

export const DEMO_PARTNERS = ['a', 'b'].map((letter) => ({
  partnerId: `test-partner-${letter}`,
  name: `Sample Partner ${letter.toUpperCase()}`,
  apiKey: `test-partner-${letter}`,
  webhookSecret: `test-webhook-secret-${letter}`,
}));

export async function seedDemoPartners(db: Db, hooksBaseUrl: string): Promise<void> {
  await db
    .insert(partners)
    .values(
      DEMO_PARTNERS.map((p) => ({
        partnerId: p.partnerId,
        name: p.name,
        apiKeyHash: hashApiKey(p.apiKey),
        webhookUrl: `${hooksBaseUrl.replace(/\/$/, '')}/partner-hooks/${p.partnerId}`,
        webhookSecret: p.webhookSecret,
      })),
    )
    .onConflictDoUpdate({
      target: partners.partnerId,
      set: {
        apiKeyHash: sql`excluded.api_key_hash`,
        webhookUrl: sql`excluded.webhook_url`,
        webhookSecret: sql`excluded.webhook_secret`,
      },
    });
}
