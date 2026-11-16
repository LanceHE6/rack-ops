/**
 * 主题状态：全局单例 + 订阅。
 * React 组件用 useTheme() 订阅；非组件代码用 getTheme()。
 * 切换时同步 html[data-theme]、html/body 的 dark 类与 localStorage。
 */
export type Theme = 'dark' | 'light';

const STORAGE_KEY = 'rackops_theme';

function readInitial(): Theme {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

let current: Theme = readInitial();
const subscribers = new Set<(t: Theme) => void>();

export function applyTheme(theme: Theme) {
  current = theme;
  const dark = theme === 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.classList.toggle('dark', dark);
  if (document.body) document.body.classList.toggle('dark', dark);
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    /* 忽略隐私模式下的写入失败 */
  }
  subscribers.forEach((fn) => fn(theme));
}

export function getTheme(): Theme {
  return current;
}

export function subscribeTheme(fn: (t: Theme) => void): () => void {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}
