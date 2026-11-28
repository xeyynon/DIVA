import { describe, expect, it } from 'vitest';
import { dbConfig } from './db';

describe('dbConfig', () => {
  it('takes host and database from DATABASE_URL but always logs in as the service role', () => {
    const config = dbConfig('batch', {
      DATABASE_URL: 'postgres://someone:else@db.internal:6000/diva_bw',
      BATCH_DB_PASSWORD: 'test-pw',
    });
    expect(config).toMatchObject({
      host: 'db.internal',
      port: 6000,
      database: 'diva_bw',
      user: 'svc_batch',
      password: 'test-pw',
      options: '-c search_path=batch',
    });
  });

  it('defaults to the lead database on localhost', () => {
    expect(dbConfig('workflow', {})).toMatchObject({ host: 'localhost', port: 5432, database: 'diva' });
  });
});
