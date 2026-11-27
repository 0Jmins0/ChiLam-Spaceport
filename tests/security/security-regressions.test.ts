import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createPurposeUploadKey,
  hasAllowedFileSignature,
  hasImageSignature,
  isPurposeUploadKey,
  parseUploadPurpose,
  validateRequestContentLength,
  validateUploadFile,
} from '../../src/app/api/upload/upload-policy';

const projectRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

function readProjectFile(relativePath: string): string {
  return readFileSync(path.join(projectRoot, ...relativePath.split('/')), 'utf8');
}

function listSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolutePath = path.join(directory, entry.name);
    return entry.isDirectory() ? listSourceFiles(absolutePath) : [absolutePath];
  });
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

test('admin-content 对视频、音频和 PDF 同样校验真实文件签名', () => {
  assert.equal(
    hasAllowedFileSignature('video/mp4', new TextEncoder().encode('\0\0\0\u0018ftypisom0000')),
    true,
  );
  assert.equal(
    hasAllowedFileSignature(
      'video/quicktime',
      new TextEncoder().encode('\0\0\0\u0018ftypqt  0000'),
    ),
    true,
  );
  assert.equal(
    hasAllowedFileSignature('video/webm', Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3])),
    true,
  );
  assert.equal(hasAllowedFileSignature('audio/mpeg', new TextEncoder().encode('ID3')), true);
  assert.equal(
    hasAllowedFileSignature('audio/wav', new TextEncoder().encode('RIFF0000WAVE')),
    true,
  );
  assert.equal(hasAllowedFileSignature('audio/ogg', new TextEncoder().encode('OggS')), true);
  assert.equal(hasAllowedFileSignature('audio/aac', Uint8Array.from([0xff, 0xf1])), true);
  assert.equal(
    hasAllowedFileSignature('application/pdf', new TextEncoder().encode('%PDF-1.7')),
    true,
  );
  assert.equal(hasAllowedFileSignature('video/mp4', new TextEncoder().encode('<html>')), false);
});

test('upload 路由在解析请求体前鉴权并限制请求大小', () => {
  for (const file of [
    'src/app/api/upload/route.ts',
    'src/app/api/upload/presign/route.ts',
    'src/app/api/upload/confirm/route.ts',
  ]) {
    const source = readProjectFile(file);
    const guardIndex = source.indexOf('authenticateUploadActor(request)');
    assert.notEqual(guardIndex, -1, `${file} 缺少预解析鉴权`);
    const bodyIndex = Math.max(
      source.indexOf('request.formData()'),
      source.indexOf('request.json()'),
    );
    assert.ok(guardIndex < bodyIndex, `${file} 必须先鉴权再解析请求体`);
    assert.match(source, /validateRequestContentLength/);
  }

  assert.equal(validateRequestContentLength(null, 100), null);
  assert.equal(validateRequestContentLength('100', 100), null);
  assert.match(validateRequestContentLength('101', 100) ?? '', /超出限制/);
  assert.match(validateRequestContentLength('invalid', 100) ?? '', /无效/);
});

test('预签名确认不再跳过 admin-content 文件签名校验', () => {
  const source = readProjectFile('src/app/api/upload/confirm/route.ts');
  const start = source.indexOf('async function verifyUploadedObject');
  const end = source.indexOf('export async function POST');
  const verifier = source.slice(start, end);
  assert.match(verifier, /hasAllowedFileSignature\(mimeType, bytes\)/);
  assert.doesNotMatch(verifier, /admin-content/);
  assert.match(verifier, /signatureResponse\.status !== 206/);
});

test('管理员原位编辑临时文件使用私有 R2 bucket 并只在保存时晋升', () => {
  const r2 = readProjectFile('src/lib/r2.ts');
  const presign = readProjectFile('src/app/api/admin/edit/uploads/presign/route.ts');
  const cleanup = readProjectFile('src/app/api/admin/edit/uploads/cleanup/route.ts');
  const commit = readProjectFile('src/lib/admin-edit-commit.ts');

  assert.match(r2, /getEnv\(['"]R2_PRIVATE_BUCKET_NAME['"]\)/);
  assert.match(r2, /new GetObjectCommand/);
  assert.match(r2, /copyPrivateFileToPublic/);
  assert.match(presign, /getPresignedAdminEditUploadUrl/);
  assert.match(cleanup, /deletePrivateFiles\(keys\)/);
  assert.match(commit, /copyPrivateFileToPublic\(upload\.tempKey, finalKey\)/);
  assert.match(commit, /deletePrivateFiles\(keys\)/);
  assert.doesNotMatch(cleanup, /deleteFiles\(keys\)/);
});

test('私有 Edit Mode 孤立对象只允许管理员预览后显式清理', () => {
  const route = readProjectFile('src/app/api/admin/edit/uploads/cleanup-stale/route.ts');
  const r2 = readProjectFile('src/lib/r2.ts');
  const panel = readProjectFile('src/components/admin/PrivateUploadCleanupPanel.tsx');

  assert.ok(route.indexOf('verifyAdmin(request)') < route.indexOf('request.json()'));
  assert.match(route, /olderThanHours < 24/);
  assert.match(route, /apply === true/);
  assert.match(route, /listStaleAdminEditTempObjects/);
  assert.match(route, /requestedKeys/);
  assert.match(route, /deletePrivateFiles\(requestedKeys\)/);
  assert.match(route, /预览对象已变化/);
  assert.match(r2, /Prefix: 'temp\/admin-edits\/'/);
  assert.match(r2, /maxScanned/);
  assert.doesNotMatch(r2, /Prefix: ['"]images\//);
  assert.match(panel, /先预览/);
  assert.match(panel, /result\?\.objects\.map/);
  assert.match(panel, /window\.confirm/);
});

test('浏览器会话只使用 HttpOnly Cookie，不再读取或发送 user JWT', () => {
  const clientSources = listSourceFiles(path.join(projectRoot, 'src'))
    .filter((file) => /\.(?:ts|tsx)$/.test(file))
    .map((file) => ({ file, source: readFileSync(file, 'utf8') }))
    .filter(({ source }) => /^['"]use client['"];?/m.test(source));

  for (const { file, source } of clientSources) {
    const relativePath = path.relative(projectRoot, file);
    assert.doesNotMatch(
      source,
      /localStorage\.(?:getItem|setItem)\(['"]user_token['"]\)/,
      relativePath,
    );
    assert.doesNotMatch(source, /\badminToken\b/, relativePath);
    assert.doesNotMatch(source, /Authorization\s*:\s*`Bearer\s+\$\{/, relativePath);
  }

  const authProvider = readProjectFile('src/components/auth/AuthProvider.tsx');
  assert.match(authProvider, /localStorage\.removeItem\(['"]user_token['"]\)/);
  assert.equal((authProvider.match(/user_token/g) ?? []).length, 1);
});

test('登录、注册和改密只通过 Cookie 轮换会话，不在 JSON 中返回 JWT', () => {
  for (const file of [
    'src/app/api/auth/login/route.ts',
    'src/app/api/auth/register/route.ts',
    'src/app/api/user/password/route.ts',
  ]) {
    const source = readProjectFile(file);
    assert.match(source, /setUserSessionCookie\(response, token\)/, file);
    assert.doesNotMatch(source, /data\s*:\s*\{\s*token\s*[,}]/, file);
    assert.doesNotMatch(source, /success\s*:\s*true\s*,\s*token\b/, file);
  }
});

test('用户 Cookie 属性、CSRF 限制和登出撤销保持启用', () => {
  const auth = readProjectFile('src/lib/auth.ts');
  assert.match(auth, /httpOnly:\s*true/);
  assert.match(auth, /secure:\s*process\.env\.NODE_ENV === ['"]production['"]/);
  assert.match(auth, /sameSite:\s*['"]strict['"]/);
  assert.match(auth, /cookieToken && \(safeMethod \|\| isSameOriginRequest\(request\)\)/);
  assert.match(auth, /return getBearerToken\(request\)/);

  const logout = readProjectFile('src/app/api/auth/logout/route.ts');
  assert.match(logout, /authVersion:\s*\{\s*increment:\s*1\s*\}/);
  assert.match(logout, /clearUserSessionCookie\(response\)/);
});

test('原有用户和管理员浏览器写操作显式携带同源 Cookie', () => {
  const cookieClientFiles = [
    'src/app/profile/page.tsx',
    'src/components/edit/CreateEntryModal.tsx',
    'src/components/edit/EditModeProvider.tsx',
    'src/components/edit/EditableImage.tsx',
    'src/components/edit/EditableMediaGallery.tsx',
    'src/components/gallery/CreateCollectionModal.tsx',
    'src/components/gallery/GalleryGrid.tsx',
    'src/components/guestbook/CommentSection.tsx',
    'src/components/guestbook/GuestbookCardActions.tsx',
    'src/components/guestbook/GuestbookForm.tsx',
    'src/components/guestbook/ImageUploader.tsx',
    'src/components/guestbook/LikeButton.tsx',
    'src/components/profile/EditMessageModal.tsx',
    'src/components/profile/MessageList.tsx',
    'src/components/profile/SettingsForm.tsx',
    'src/components/relations/ContentRelationEditor.tsx',
    'src/components/updates/UpdateCategoryVisibilityPanel.tsx',
    'src/components/updates/UpdateItemVisibilityToggle.tsx',
    'src/components/updates/UpdatesAdminPanel.tsx',
  ];

  for (const file of cookieClientFiles) {
    assert.match(readProjectFile(file), /credentials:\s*['"]include['"]/, file);
  }
});
