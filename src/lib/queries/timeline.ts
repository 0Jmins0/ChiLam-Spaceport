import { prisma } from '@/lib/db';
import { getContentSummary } from '@/lib/content-relations';
import { isAllowedContentType } from '@/lib/content-types';

export async function getTimelineEvents(limit = 20) {
  const events = await prisma.timelineEvent.findMany({
    where: { isVisible: true },
    orderBy: [{ date: 'desc' }, { sortOrder: 'asc' }],
    take: limit,
  });
  const publicEvents = await Promise.all(
    events.map(async (event) => {
      if (!event.relatedType && !event.relatedId) return event;
      if (
        !event.relatedType ||
        !event.relatedId ||
        !isAllowedContentType(event.relatedType)
      ) {
        return null;
      }

      const related = await getContentSummary(event.relatedType, event.relatedId);
      return related ? event : null;
    }),
  );

  return publicEvents.filter((event): event is NonNullable<typeof event> => event !== null);
}
