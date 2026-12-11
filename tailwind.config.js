/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // 全部映射到 CSS 变量：类名不变即可整体换肤
        ink: {
          1000: 'rgb(var(--ink-1000) / <alpha-value>)',
          975: 'rgb(var(--ink-975) / <alpha-value>)',
          950: 'rgb(var(--ink-950) / <alpha-value>)',
          900: 'rgb(var(--ink-900) / <alpha-value>)',
          850: 'rgb(var(--ink-850) / <alpha-value>)',
          800: 'rgb(var(--ink-800) / <alpha-value>)',
          700: 'rgb(var(--ink-700) / <alpha-value>)',
          600: 'rgb(var(--ink-600) / <alpha-value>)'
        },
        canvas: 'rgb(var(--bg-canvas) / <alpha-value>)',
        surface: {
          DEFAULT: 'rgb(var(--bg-surface) / <alpha-value>)',
          raised: 'rgb(var(--bg-surface-raised) / <alpha-value>)',
          overlay: 'rgb(var(--bg-surface-overlay) / <alpha-value>)'
        },
        border: {
          subtle: 'rgb(var(--border-subtle) / <alpha-value>)',
          DEFAULT: 'rgb(var(--border-default) / <alpha-value>)',
          strong: 'rgb(var(--border-strong) / <alpha-value>)'
        },
        text: {
          primary: 'rgb(var(--text-primary) / <alpha-value>)',
          secondary: 'rgb(var(--text-secondary) / <alpha-value>)',
          tertiary: 'rgb(var(--text-tertiary) / <alpha-value>)',
          disabled: 'rgb(var(--text-disabled) / <alpha-value>)'
        },
        success: 'rgb(var(--success) / <alpha-value>)',
        warning: 'rgb(var(--warning) / <alpha-value>)',
        danger: 'rgb(var(--danger) / <alpha-value>)',
        info: 'rgb(var(--info) / <alpha-value>)',
        accent: {
          DEFAULT: 'rgb(var(--accent) / <alpha-value>)',
          soft: 'rgb(var(--accent-soft) / <alpha-value>)',
          deep: 'rgb(var(--accent-deep) / <alpha-value>)',
          2: 'rgb(var(--accent-2) / <alpha-value>)'
        }
      },
      fontFamily: {
        // Inter-first for systems that have it; system-stack fallback needs no download.
        sans: [
          'Inter',
          'system-ui',
          '-apple-system',
          'Segoe UI',
          'Microsoft YaHei UI',
          'Microsoft YaHei',
          'PingFang SC',
          'sans-serif'
        ],
        // Display stack: same files as sans, paired with wider tracking via letterSpacing.display.
        display: [
          'Inter',
          'system-ui',
          '-apple-system',
          'Segoe UI',
          'Microsoft YaHei UI',
          'Microsoft YaHei',
          'PingFang SC',
          'sans-serif'
        ]
      },
      fontSize: {
        display: ['48px', { lineHeight: '1.05', fontWeight: '700' }],
        headline: ['30px', { lineHeight: '1.15', fontWeight: '650' }],
        title: ['18px', { lineHeight: '1.3', fontWeight: '650' }],
        body: ['14px', { lineHeight: '1.6', fontWeight: '400' }],
        caption: ['12px', { lineHeight: '1.5', fontWeight: '400' }]
      },
      letterSpacing: {
        cinema: '0.22em',
        display: '-0.01em'
      },
      transitionTimingFunction: {
        cinema: 'cubic-bezier(0.22, 1, 0.36, 1)',
        spring: 'cubic-bezier(0.34, 1.4, 0.64, 1)'
      },
      keyframes: {
        // Transform route (compositor-friendly): the sweep band in
        // global.css `.skeleton::after` is 200% wide and slides across.
        shimmer: {
          '0%': { transform: 'translateX(-100%)' },
          '100%': { transform: 'translateX(100%)' }
        },
        'page-enter': {
          from: { opacity: '0', transform: 'translateY(8px)' },
          to: { opacity: '1', transform: 'translateY(0)' }
        },
        'hero-in': {
          from: { opacity: '0', transform: 'scale(1.02)' },
          to: { opacity: '1', transform: 'scale(1)' }
        },
        'poster-in': {
          from: { opacity: '0', transform: 'translateY(10px)' },
          to: { opacity: '1', transform: 'translateY(0)' }
        },
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' }
        },
        'slide-up': {
          from: { opacity: '0', transform: 'translateY(14px)' },
          to: { opacity: '1', transform: 'translateY(0)' }
        },
        'scale-in': {
          from: { opacity: '0', transform: 'scale(0.96)' },
          to: { opacity: '1', transform: 'scale(1)' }
        },
        'slide-in-right': {
          from: { opacity: '0', transform: 'translateX(24px)' },
          to: { opacity: '1', transform: 'translateX(0)' }
        },
        float: {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-6px)' }
        },
        'pulse-glow': {
          '0%, 100%': { opacity: '0.45', transform: 'scale(1)' },
          '50%': { opacity: '0.8', transform: 'scale(1.06)' }
        },
        'sheen': {
          '0%': { transform: 'translateX(-120%) skewX(-18deg)' },
          '100%': { transform: 'translateX(220%) skewX(-18deg)' }
        }
      },
      animation: {
        shimmer: 'shimmer 1.6s linear infinite',
        'fade-in': 'fade-in 0.25s ease-out both',
        'slide-up': 'slide-up 0.3s cubic-bezier(0.22, 1, 0.36, 1) both',
        'scale-in': 'scale-in 0.22s cubic-bezier(0.22, 1, 0.36, 1) both',
        'slide-in-right': 'slide-in-right 0.28s cubic-bezier(0.22, 1, 0.36, 1) both',
        float: 'float 4s ease-in-out infinite',
        'pulse-glow': 'pulse-glow 6s ease-in-out infinite',
        sheen: 'sheen 0.9s ease-out',
        'page-enter': 'page-enter 0.32s cubic-bezier(0.22, 1, 0.36, 1) both',
        'hero-in': 'hero-in 0.5s cubic-bezier(0.22, 1, 0.36, 1) both',
        // Stagger is driven by inline animation-delay on each poster.
        'poster-in': 'poster-in 0.38s cubic-bezier(0.22, 1, 0.36, 1) both'
      },
      boxShadow: {
        // Editorial elevation: 1px ring + restrained soft shadow (no colour bloom).
        'elevation-1':
          '0 0 0 1px rgb(255 255 255 / 0.06), 0 8px 24px -18px rgb(0 0 0 / 0.85), inset 0 1px 0 rgb(255 255 255 / 0.05)',
        'elevation-2':
          '0 0 0 1px rgb(255 255 255 / 0.07), 0 18px 44px -26px rgb(0 0 0 / 0.92), inset 0 1px 0 rgb(255 255 255 / 0.06)',
        'elevation-3':
          '0 0 0 1px rgb(255 255 255 / 0.08), 0 32px 72px -34px rgb(0 0 0 / 0.96), inset 0 1px 0 rgb(255 255 255 / 0.07)',
        glow: '0 0 0 1px rgb(var(--accent) / 0.25), 0 12px 40px -12px rgb(var(--accent) / 0.45)',
        panel: '0 18px 50px -20px rgb(0 0 0 / 0.85)',
        cinema:
          '0 1px 0 0 rgb(255 255 255 / 0.06) inset, 0 24px 70px -30px rgb(0 0 0 / 0.95)',
        lift: '0 18px 44px -22px rgb(0 0 0 / 0.9), 0 1px 0 0 rgb(255 255 255 / 0.07) inset',
        dock: '0 24px 60px -26px rgb(0 0 0 / 0.95), 0 1px 0 0 rgb(255 255 255 / 0.08) inset',
        halo: '0 0 0 1px rgb(var(--accent) / 0.28), 0 22px 60px -26px rgb(var(--accent) / 0.55)',
        sm: '0 1px 2px rgb(0 0 0 / 0.35)',
        card: '0 16px 40px -28px rgb(0 0 0 / 0.9)',
        overlay: '0 32px 80px -36px rgb(0 0 0 / 0.95)'
      },
      borderRadius: {
        control: '10px',
        poster: '10px',
        card: '14px',
        panel: '18px',
        sheet: '28px'
      },
      transitionDuration: {
        control: '150ms',
        panel: '220ms'
      }
    }
  },
  plugins: []
}
