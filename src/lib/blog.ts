import { getCollection } from 'astro:content';

/** Published posts, newest first. A post marked `draft: true` shows only under `astro dev`. */
export async function posts() {
	const all = await getCollection('blog', ({ data }) => import.meta.env.DEV || !data.draft);
	return all.sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
}

export function formatDate(date: Date) {
	return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}
