import { useEffect, useState } from 'react';
import { Theme, getTheme, subscribeTheme } from './theme';

/** 订阅全局主题；组件在主题切换时自动重渲染。 */
export function useTheme(): Theme {
  const [theme, setTheme] = useState<Theme>(getTheme());
  useEffect(() => subscribeTheme(setTheme), []);
  return theme;
}
