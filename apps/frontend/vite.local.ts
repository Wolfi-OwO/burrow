import { mergeConfig } from 'vite';
import base from './vite.config';
export default mergeConfig(base, { server: { port: 5201, strictPort: true, proxy: { '/api': { target: 'https://burrow.woofi-developments.at', changeOrigin: true, cookieDomainRewrite: 'localhost' } } } });
