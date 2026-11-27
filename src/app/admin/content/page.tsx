import Link from 'next/link';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';

const contentSections = [
  { href: '/updates', label: '动态资讯', description: '新闻、社交媒体与路透' },
  { href: '/interviews', label: '访谈', description: '图文、音频及视频访谈' },
  { href: '/screens', label: '影视综艺', description: '电影、电视剧与综艺' },
  { href: '/performances', label: '演出', description: '演唱会、舞台与音乐剧' },
  { href: '/activities', label: '品牌活动', description: '代言合作与直播' },
  { href: '/archives', label: '资料库', description: '专辑与杂志档案' },
  { href: '/gallery', label: '相册媒体', description: '图片、视频、音频与合集' },
  { href: '/messages', label: '留言审核', description: '留言、故事与反馈' },
];

export default function AdminContentPage() {
  return (
    <>
      <AdminPageHeader eyebrow="CONTENT MANAGEMENT" title="内容管理" description="保留并复用现有前台原位编辑能力。从对应栏目进入后，可继续使用管理员编辑模式。" />
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {contentSections.map((section) => (
          <Link key={section.href} href={section.href} className="rounded-md border border-border-gold bg-bg-dark/45 px-4 py-4 transition-colors hover:border-accent/60 hover:bg-bg-dark/70">
            <h3 className="text-sm font-medium text-text-primary">{section.label}</h3>
            <p className="mt-1 text-xs text-text-muted">{section.description}</p>
            <p className="mt-4 text-[11px] text-accent">打开前台栏目 →</p>
          </Link>
        ))}
      </section>
    </>
  );
}
