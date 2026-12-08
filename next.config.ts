import type { NextConfig } from 'next';

const config: NextConfig = {
  serverExternalPackages: ['sqlite-vec'],
  devIndicators: false,
};
export default config;
