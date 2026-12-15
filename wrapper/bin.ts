import { hostMain, isHostCall } from './control/chrome-host.ts';

if (isHostCall(process.argv)) await hostMain();
else await import('./main.ts');
