import { PORTS } from '@diva/contracts';
import { log } from '@diva/platform';
import { createSimulatorApp } from './app';

createSimulatorApp().listen(PORTS.simulators, () => {
  log('simulators').info('listening', { port: PORTS.simulators });
});
