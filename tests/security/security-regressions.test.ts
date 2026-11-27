import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createPurposeUploadKey,
  hasImageSignature,
  isPurposeUploadKey,
  parseUploadPurpose,
  validateUploadFile,
} from '../../src/app/api/upload/upload-policy';

const projectRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

function readProjectFile(relativePath: string): string {
  return readFileSync(path.join(projectRoot, ...relativePath.split('/')), 'utf8');
}

function getExportedMethodSegment(source: string, method: string): string {
  const marker = new RegExp(`export\\s+async\\s+function\\s+${method}\\s*\\(`);
  const match = marker.exec(source);
  assert.ok(match, `缺少导出的 ${method} 方法`);

  const nextExport = source.indexOf('export async function ', match.index + match[0].length);
  return source.slice(match.index, nextExport === -1 ? source.length : nextExport);
}

const protectedWriteRoutes: Array<{ file: string; methods: string[] }> = [
  { file: 'src/app/api/updates/news/route.ts', methods: ['POST'] },
  { file: 'src/app/api/updates/social/route.ts', methods: ['POST'] },
  { file: 'src/app/api/updates/sightings/route.ts', methods: ['POST'] },
  { file: 'src/app/api/interviews/route.ts', methods: ['POST'] },
  { file: 'src/app/api/screens/route.ts', methods: ['POST'] },
  { file: 'src/app/api/performances/route.ts', methods: ['POST'] },
  { file: 'src/app/api/activities/endorsements/route.ts', methods: ['POST'] },
  { file: 'src/app/api/activities/livestreams/route.ts', methods: ['POST'] },
  { file: 'src/app/api/archives/albums/route.ts', methods: ['POST'] },
  { file: 'src/app/api/archives/magazines/route.ts', methods: ['POST'] },
  { file: 'src/app/api/announcements/route.ts', methods: ['POST'] },
  { file: 'src/app/api/messages/[id]/route.ts', methods: ['PUT', 'DELETE'] },
  {
    file: 'src/app/api/performances/[slug]/relation/route.ts',
    methods: ['POST', 'DELETE'],
  },
];

test('管理员正式写路由在解析请求或访问数据库前调用 verifyAdmin', () => {
  for (const route of protectedWriteRoutes) {
    const source = readProjectFile(route.file);
    assert.match(
      source,
      /import\s+\{[^}]*verifyAdmin[^}]*\}\s+from\s+['"]@\/lib\/auth['"]/,
      route.file,
    );

    for (const method of route.methods) {
      const segment = getExportedMethodSegment(source, method);
      const guardIndex = segment.indexOf('verifyAdmin(request)');
      assert.notEqual(guardIndex, -1, `${route.file} 的 ${method} 缺少 verifyAdmin`);

      const requestBodyIndex = segment.indexOf('request.json()');
      if (requestBodyIndex !== -1) {
        assert.ok(
          guardIndex < requestBodyIndex,
          `${route.file} 的 ${method} 必须先鉴权再解析请求体`,
        );
      }

      const databaseIndex = segment.indexOf('prisma.');
      if (databaseIndex !== -1) {
        assert.ok(guardIndex < databaseIndex, `${route.file} 的 ${method} 必须先鉴权再访问数据库`);
      }
    }
  }
});

test('旧管理员登录入口保持 410 Gone', () => {
  const source = readProjectFile('src/app/api/admin/login/route.ts');
  const post = getExportedMethodSegment(source, 'POST');

  assert.match(post, /status:\s*410\b/);
  assert.match(post, /LEGACY_ADMIN_LOGIN_DISABLED/);
});

test('Next Image 不允许访问本机或内网地址', () => {
  const source = readProjectFile('next.config.ts');
  assert.doesNotMatch(source, /dangerouslyAllowLocalIP\s*:\s*true\b/);
});

test('公开审核查询不使用 status != REJECTED', () => {
  const queryDirectory = path.join(projectRoot, 'src', 'lib', 'queries');
  const publicQueryFiles = readdirSync(queryDirectory)
    .filter((file) => file.endsWith('.ts') && file !== 'user.ts')
    .map((file) => `src/lib/queries/${file}`);
  const additionalPublicFiles = [
    'src/app/updates/page.tsx',
    'src/app/api/updates/[id]/route.ts',
    'src/app/api/messages/[id]/comments/route.ts',
    'src/app/api/productions/search/route.ts',
  ];
  const forbiddenPatterns = [
    /status\s*:\s*\{\s*not\s*:\s*['"]REJECTED['"]/,
    /status\s*!==?\s*['"]REJECTED['"]/,
    /NOT\s*:\s*\{\s*status\s*:\s*['"]REJECTED['"]/,
  ];

  for (const file of [...publicQueryFiles, ...additionalPublicFiles]) {
    const source = readProjectFile(file);
    for (const pattern of forbiddenPatterns) {
      assert.doesNotMatch(source, pattern, `${file} 仍会公开非 APPROVED 内容`);
    }
  }
});

test('upload purpose 只接受已定义用途', () => {
  assert.equal(parseUploadPurpose('avatar'), 'avatar');
  assert.equal(parseUploadPurpose('guestbook'), 'guestbook');
  assert.equal(parseUploadPurpose('admin-content'), 'admin-content');
  assert.equal(parseUploadPurpose(''), null);
  assert.equal(parseUploadPurpose('news'), null);
  assert.equal(parseUploadPurpose(null), null);
});

test('upload key 绑定 purpose 和 actor，并拒绝路径穿越', () => {
  const key = createPurposeUploadKey('avatar', 'user-123', '头像 final.png');

  assert.equal(isPurposeUploadKey(key, 'avatar', 'user-123'), true);
  assert.equal(isPurposeUploadKey(key, 'avatar', 'user-456'), false);
  assert.equal(isPurposeUploadKey(key, 'guestbook', 'user-123'), false);
  assert.equal(
    isPurposeUploadKey('uploads/avatar/user-123/../other/file.png', 'avatar', 'user-123'),
    false,
  );
  assert.equal(
    isPurposeUploadKey('uploads/avatar/user-123\\file.png', 'avatar', 'user-123'),
    false,
  );
});

test('upload MIME 和大小限制符合用途策略', () => {
  const mb = 1024 * 1024;

  assert.equal(validateUploadFile('avatar', 'image/jpeg', 2 * mb), null);
  assert.match(validateUploadFile('avatar', 'image/jpeg', 2 * mb + 1) ?? '', /超出限制/);
  assert.match(validateUploadFile('avatar', 'video/mp4', mb) ?? '', /不支持/);

  assert.equal(validateUploadFile('guestbook', 'image/webp', 10 * mb), null);
  assert.match(validateUploadFile('guestbook', 'image/webp', 10 * mb + 1) ?? '', /超出限制/);

  assert.equal(validateUploadFile('admin-content', 'video/mp4', 512 * mb), null);
  assert.match(validateUploadFile('admin-content', 'video/mp4', 512 * mb + 1) ?? '', /超出限制/);
  assert.match(validateUploadFile('admin-content', 'text/html', 100) ?? '', /不支持/);
  assert.match(validateUploadFile('avatar', 'image/png', 0) ?? '', /大小无效/);
});

test('图片签名识别支持允许格式并拒绝伪造内容', () => {
  assert.equal(hasImageSignature('image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0x00])), true);
  assert.equal(
    hasImageSignature(
      'image/png',
      Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ),
    true,
  );
  assert.equal(hasImageSignature('image/gif', new TextEncoder().encode('GIF89a')), true);
  assert.equal(hasImageSignature('image/webp', new TextEncoder().encode('RIFF0000WEBP')), true);

  assert.equal(hasImageSignature('image/jpeg', new TextEncoder().encode('<html>')), false);
  assert.equal(hasImageSignature('image/png', Uint8Array.from([0x89, 0x50, 0x4e])), false);
  assert.equal(hasImageSignature('image/webp', new TextEncoder().encode('RIFF0000NOPE')), false);
  assert.equal(hasImageSignature('image/avif', new Uint8Array(16)), false);
});
