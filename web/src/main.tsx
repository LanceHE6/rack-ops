import React from 'react';
import ReactDOM from 'react-dom/client';
import { HeroUIProvider } from '@heroui/react';
import App from './App';
import { FullScreenLoadingProvider } from './components/FullScreenLoading';
import { applyTheme, getTheme } from './theme';
import './index.css';

// 首帧渲染前立即按 localStorage 应用主题，避免刷新闪烁
applyTheme(getTheme());

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <HeroUIProvider>
      <FullScreenLoadingProvider>
        <App />
      </FullScreenLoadingProvider>
    </HeroUIProvider>
  </React.StrictMode>
);
