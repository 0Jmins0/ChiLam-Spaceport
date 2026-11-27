import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DATABASE_URL ??= 'postgresql://user:pass@127.0.0.1:5432/chilam-test';

const draftServicePromise = import('../../src/lib/ingestion/draft-service');
import { parseInterviewMetadata } from '../../src/lib/ingestion/publication/helpers';

test('人工关系只接受白名单目标和关系类型并规范化字段', async () => {
  const { IngestionValidationError, validateEditorRelatedContent } = await draftServicePromise;
  assert.deepEqual(
    validateEditorRelatedContent([
      {
        targetType: 'performance',
        targetId: 'performance-1',
        relationType: 'stage_of',
        note: '人工确认',
        sortOrder: 3,
        targetTitle: '演唱会',
      },
    ]),
    [
      {
        targetType: 'performance',
        targetId: 'performance-1',
        relationType: 'stage_of',
        note: '人工确认',
        sortOrder: 3,
        targetTitle: '演唱会',
        targetSubtitle: null,
      },
    ],
  );
  assert.throws(
    () =>
      validateEditorRelatedContent([
        {
          targetType: 'user',
          targetId: 'admin-1',
          relationType: 'owner',
          sortOrder: 0,
        },
      ]),
    IngestionValidationError,
  );
});

test('Interview 人工元数据严格校验媒体类型和 HTTPS 嵌入链接', async () => {
  const { validateEditorMetadata } = await draftServicePromise;
  assert.deepEqual(
    validateEditorMetadata({
      mediaType: 'video',
      host: '主持人',
      location: '',
      duration: '12:30',
      embedUrl: 'https://www.youtube.com/embed/example',
    }),
    {
      mediaType: 'VIDEO',
      host: '主持人',
      location: null,
      duration: '12:30',
      embedUrl: 'https://www.youtube.com/embed/example',
    },
  );
  assert.throws(
    () => validateEditorMetadata({ mediaType: 'LIVE', embedUrl: 'https://example.com' }),
    /mediaType/,
  );
  assert.throws(
    () => validateEditorMetadata({ mediaType: 'TEXT', embedUrl: 'http://example.com' }),
    /HTTPS/,
  );
  assert.throws(() => validateEditorMetadata(null), /object/);
});

test('人工核实状态只接受固定枚举', async () => {
  const { validateVerificationStatus } = await draftServicePromise;
  assert.equal(validateVerificationStatus('VERIFIED'), 'VERIFIED');
  assert.throws(() => validateVerificationStatus('TRUST_ME'), /verificationStatus/);
});

test('Interview 发布元数据优先采用人工值且不回填人工清空字段', () => {
  const metadata = parseInterviewMetadata(
    {
      mediaType: 'TEXT',
      host: null,
      location: '香港',
      duration: null,
      embedUrl: 'https://example.com/embed/interview',
    },
    {
      interviewMediaType: 'VIDEO',
      host: 'AI 主持人',
      duration: '30:00',
      embedUrl: 'https://example.com/ai',
    },
    [],
  );

  assert.deepEqual(metadata, {
    mediaType: 'TEXT',
    host: undefined,
    location: '香港',
    duration: undefined,
    embedUrl: 'https://example.com/embed/interview',
  });
});

test('未人工保存的原始嵌入链接不会进入正式 Interview iframe', () => {
  const metadata = parseInterviewMetadata(
    null,
    {
      interviewMediaType: 'VIDEO',
      host: '来源主持人',
      embedUrl: 'https://untrusted.example/embed/interview',
    },
    [],
  );

  assert.equal(metadata.mediaType, 'VIDEO');
  assert.equal(metadata.host, '来源主持人');
  assert.equal(metadata.embedUrl, undefined);
});
