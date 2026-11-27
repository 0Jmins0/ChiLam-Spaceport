export interface AdminNavigationItem {
  href: string;
  label: string;
  description: string;
  code: string;
}

export const ADMIN_NAVIGATION: AdminNavigationItem[] = [
  { href: '/admin', label: '工作台', description: '概览与待办', code: 'OV' },
  { href: '/admin/review', label: 'AI 待审核', description: '草稿审核收件箱', code: 'AI' },
  {
    href: '/admin/notifications',
    label: '管理员通知',
    description: '告警、失败与日报',
    code: 'NT',
  },
  { href: '/admin/content', label: '内容管理', description: '前台原位编辑入口', code: 'CM' },
  { href: '/admin/operations', label: '采集运行', description: '渠道与任务状态', code: 'OP' },
  { href: '/admin/audit', label: '审计记录', description: '采集、审核与发布追溯', code: 'AU' },
  { href: '/admin/import', label: 'JSON 导入', description: '离线采集结果入箱', code: 'IM' },
];
