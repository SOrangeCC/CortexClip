/** @type {import('tailwindcss').Config} */
// 颜色全部取自 index.css 中的 Apple 语义色变量，浅色 / 深色由 html.dark 切换
const sys = (name) => `rgb(var(--${name}) / <alpha-value>)`
const flat = (name) => `var(--${name})`

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        void: '#0B0B14',
        deep: '#1C1C1E',
        accent: sys('blue'),
        cyanx: sys('cyan'),
        coral: sys('red'),
        violetx: sys('purple'),
        emeraldx: sys('green'),
        // label / secondaryLabel / tertiaryLabel
        label: sys('label'),
        label2: 'rgb(var(--label-c) / 0.6)',
        label3: 'rgb(var(--label-c) / 0.3)',
        // systemFill / separator / 控件底色
        fill: flat('fill'),
        fillstrong: flat('fill-strong'),
        sep: flat('sep'),
        track: flat('track'),
        thumb: flat('thumb'),
        bubble: flat('bubble'),
        scrim: flat('scrim'),
        pop: flat('pop'),
      },
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', '"SF Pro Text"', '"Inter Variable"', '"PingFang SC"', '"Microsoft YaHei UI"', '"Microsoft YaHei"', 'system-ui', 'sans-serif'],
        mono: ['"SF Mono"', 'ui-monospace', '"Cascadia Code"', 'Consolas', 'monospace'],
      },
      keyframes: {
        breathe: {
          '0%,100%': { opacity: '0.55', transform: 'scale(0.92)' },
          '50%': { opacity: '1', transform: 'scale(1.08)' },
        },
        slideIn: {
          '0%': { opacity: '0', transform: 'translateY(24px) scale(0.96)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
        fadeUp: {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        scan: {
          '0%': { transform: 'translateX(-100%)' },
          '100%': { transform: 'translateX(100%)' },
        },
      },
      animation: {
        breathe: 'breathe 2s ease-in-out infinite',
        slideIn: 'slideIn .45s cubic-bezier(.2,.8,.2,1) both',
        fadeUp: 'fadeUp .35s ease-out both',
        scan: 'scan 1.1s linear infinite',
      },
    },
  },
  plugins: [],
}
