import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      boxShadow: { panel: '0 2px 5px #18393006, 0 7px 18px #18393004' },
      colors: {
        linen: '#f2f2e9', edge: '#e5e9e3', mint: '#20cbb9', pine: '#123b31',
        ink: '#102b22',
        muted: '#566578',
        line: '#dfe6df',
        canvas: '#f4f2ee',
        accent: '#0c4439',
        up: '#1a8f68',
        down: '#d6453d',
        warn: '#c87b1e',
      },
      fontFamily: {
        display: ['Manrope', 'sans-serif'],
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
    },
  },
  plugins: [],
};
export default config;
