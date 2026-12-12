import type { APIRoute } from 'astro';
import { getFreshPublishedNews, getLearnGuides } from '../utils/content';
import { getCategoryBySlug } from '../utils/categories';

export const GET: APIRoute = async () => {
  const [articles, guides] = await Promise.all([getFreshPublishedNews(), getLearnGuides()]);

  const records = [
    ...articles.slice(0, 200).map((item) => {
      const cat = getCategoryBySlug(item.category);
      return {
        id: item.slug,
        type: 'article',
        title: item.title,
        description: item.description,
        category: item.category,
        categories: item.categories || [item.category],
        categoryName: cat?.name || item.category,
        tags: item.tags,
        companies: item.companies,
        sourceName: item.sourceName,
        publishedAt: item.publishedAt,
        image: item.image,
        imageFallback: item.imageFallback || cat?.image || '/images/category-business.svg',
        imageAlt: item.imageAlt,
        url: `/articles/${item.slug}`,
      };
    }),
    ...guides.map((guide) => ({
      id: guide.id,
      type: 'learn',
      title: guide.data.title,
      description: guide.data.description,
      category: 'learn',
      categoryName: `Learn: ${guide.data.topic}`,
      tags: guide.data.tags,
      companies: [],
      sourceName: guide.data.author,
      publishedAt: guide.data.publishedAt,
      image: guide.data.image,
      imageFallback: '/images/category-learn.svg',
      imageAlt: guide.data.imageAlt,
      url: `/learn/${guide.id}`,
    })),
  ].sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());

  return new Response(JSON.stringify(records), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
};
