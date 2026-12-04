import type { CapacitorConfig } from '@capacitor/cli';
import {apiOrigin,DEFAULT_API_ORIGIN} from './scripts/android-config.mjs';
const config: CapacitorConfig = {
  appId: 'br.com.roteirodeviagem.app', appName: 'RUAVO', webDir: 'dist',
  plugins: { TravelNative: { apiOrigin: apiOrigin(process.env.RDV_API_URL || DEFAULT_API_ORIGIN) } },
  // OpenFreeMap asks offline map downloads to carry an app-specific User-Agent.
  android: { allowMixedContent: false, appendUserAgent: 'RUAVO-Android (+https://github.com/DiegoMatheusS/Roteiro-de-Viagem)' },
};
export default config;
