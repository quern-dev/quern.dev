import rss from '@astrojs/rss';
import { posts } from '../../lib/blog';

export async function GET(context) {
	return rss({
		title: 'Quern blog',
		description: 'Notes from building Quern: what we measured, what broke, and how agents use it.',
		site: context.site,
		items: (await posts()).map((post) => ({
			title: post.data.title,
			description: post.data.description,
			pubDate: post.data.date,
			link: `/blog/${post.id}/`,
		})),
	});
}
