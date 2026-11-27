import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

function read(relativePath: string) {
  return readFileSync(path.join(projectRoot, ...relativePath.split('/')), 'utf8');
}

test('/admin layout 在渲染管理数据前执行服务端管理员鉴权', () => {
  const layout = read('src/app/admin/layout.tsx');
  const guard = read('src/app/admin/require-admin.ts');
  assert.match(layout, /await requireAdmin\(['"]\/admin['"]\)/);
  assert.match(guard, /await verifyAdmin\(/);
  assert.match(guard, /if \(!admin\) redirect\(['"]\/['"]\)/);
});

test('桌面和移动用户菜单只为 ADMIN 显示管理工作台入口', () => {
  for (const file of [
    'src/components/auth/UserMenu.tsx',
    'src/components/layout/MobileNav.tsx',
  ]) {
    const source = read(file);
    assert.match(source, /user\.role === ['"]ADMIN['"]/);
    assert.match(source, /href=['"]\/admin['"]/);
  }
});

test('Dashboard 指标来自 ingestion 数据模型且不含硬编码模拟值', () => {
  const source = read('src/app/admin/dashboard-data.ts');
  assert.match(source, /prisma\.ingestionDraft\.count/);
  assert.match(source, /prisma\.ingestionAsset\.count/);
  assert.match(source, /prisma\.ingestionSource\.count/);
  assert.match(source, /prisma\.ingestionRun\.findMany/);
  assert.doesNotMatch(source, /mock|placeholder|Math\.random/i);
});
