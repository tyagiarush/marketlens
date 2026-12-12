import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const categorySlugs = [
  'indian-stock-market',
  'global-stock-market',
  'ipo-news',
  'company-results',
  'banking-and-finance',
  'business-news',
  'economy',
  'technology-stocks',
  'mutual-funds-and-etfs',
  'cryptocurrency',
] as const;

const articles = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/articles' }),
  schema: z.object({
    title: z.string().min(10).max(140),
    description: z.string().min(30).max(260),
    category: z.enum(categorySlugs),
    publishedAt: z.string(),
    updatedAt: z.string().optional(),
    author: z.string().default('MarketLens Editorial Desk'),
    sourceName: z.string().min(2),
    sourceUrl: z.string().url(),
    image: z.string().default('/images/category-indian-markets.svg'),
    imageAlt: z.string().min(10),
    imageCredit: z.string().default('MarketLens Editorial Illustration (Original SVG)'),
    imageLicense: z.string().default('Original MarketLens Asset'),
    tags: z.array(z.string()).default([]),
    companies: z.array(z.string()).default([]),
    breaking: z.boolean().default(false),
    featured: z.boolean().default(false),
    editorPick: z.boolean().default(false),
    isSample: z.boolean().default(false),
  }),
});

const learn = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/learn' }),
  schema: z.object({
    title: z.string().min(10).max(140),
    description: z.string().min(30).max(260),
    level: z.enum(['Beginner', 'Intermediate']).default('Beginner'),
    topic: z.string(),
    categories: z.array(z.enum(categorySlugs)).default([]),
    publishedAt: z.string(),
    updatedAt: z.string().optional(),
    author: z.string().default('MarketLens Editorial Desk'),
    image: z.string().default('/images/category-learn.svg'),
    imageAlt: z.string().min(10),
    tags: z.array(z.string()).default([]),
    order: z.number().default(10),
  }),
});

export const collections = { articles, learn };
