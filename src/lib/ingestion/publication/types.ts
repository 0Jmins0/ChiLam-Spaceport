export const PUBLICATION_TARGETS = {
  NEWS_ARTICLE: 'NEWS_ARTICLE',
  SOCIAL_POST: 'SOCIAL_POST',
  INTERVIEW: 'INTERVIEW',
} as const;

export type PublicationTarget = (typeof PUBLICATION_TARGETS)[keyof typeof PUBLICATION_TARGETS];

export type PublishableAssetInput = {
  id: string;
  type: string;
  status: string;
  authorization: string;
  promotedMediaId: string | null;
  isCover: boolean;
  sortOrder: number;
};

export type PublishableAsset = PublishableAssetInput & {
  promotedMediaId: string;
};

export type RelationSuggestion = {
  targetType: string;
  targetId: string;
  relationType: string;
  note?: string;
  sortOrder: number;
};

export type ResolvedDraftFields = {
  title: string;
  summary: string | null;
  content: string | null;
  sourceName: string;
  originalUrl: string | null;
  publishedAt: Date;
  tags: string[];
};

export type PublicationResult = {
  publicationId: string;
  draftId: string;
  targetType: PublicationTarget;
  targetId: string;
  status: 'PUBLISHED';
  idempotent: boolean;
};
