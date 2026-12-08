import type { Metadata } from 'next';
import './style.css';

export const metadata: Metadata = { title: '工厂管理台', description: '订单、报价与 AI 助手' };
export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
