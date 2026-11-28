import { fixturesOn, sessionStore } from '../session';
import { createHttpApi, type Api } from './client';
import { createFixtureApi } from './fixtures';

// All or nothing: a failed live call never falls back to sample data.
export const api: Api = fixturesOn
  ? createFixtureApi(() => sessionStore.get().session?.user)
  : createHttpApi({
      getToken: () => sessionStore.get().session?.token,
      onSessionExpired: sessionStore.expire,
    });

export { ApiError } from './client';
