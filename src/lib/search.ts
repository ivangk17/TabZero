/**
 * El predicado de búsqueda local, sin React.
 *
 * Vive acá y no adentro de useContextSearch porque el omnibox lo necesita desde
 * el service worker, y ese módulo importa react en su primera línea: importarlo
 * desde el worker metería React en el grafo de background.js y quedaría
 * dependiendo de que el tree-shaking lo saque.
 *
 * Lo que NO comparte con el panel es la búsqueda semántica con IA. En el panel
 * es un debounce de 600ms sobre una interacción deliberada; en el omnibox sería
 * una llamada a la API por tecleada.
 */

const SYNONYMS: Record<string, string[]> = {
  'base de datos': ['mongodb', 'mysql', 'postgresql', 'postgres', 'supabase', 'firebase', 'redis', 'sqlite', 'database', 'prisma', 'neon', 'planetscale', 'cockroachdb', 'airtable', 'notion'],
  'base de dato':  ['mongodb', 'mysql', 'postgresql', 'postgres', 'supabase', 'firebase', 'redis', 'sqlite', 'database', 'prisma'],
  'bd':            ['mongodb', 'mysql', 'postgresql', 'postgres', 'supabase', 'firebase', 'database'],
  'db':            ['mongodb', 'mysql', 'postgresql', 'postgres', 'supabase', 'firebase', 'database'],
  'frontend':      ['react', 'vue', 'angular', 'svelte', 'nextjs', 'next.js', 'vite', 'tailwind', 'css', 'html'],
  'backend':       ['node', 'express', 'fastapi', 'django', 'rails', 'laravel', 'spring', 'nestjs', 'api'],
  'deploy':        ['vercel', 'netlify', 'heroku', 'railway', 'render', 'aws', 'gcp', 'azure', 'cloudflare'],
  'nube':          ['aws', 'gcp', 'azure', 'vercel', 'netlify', 'heroku', 'railway', 'render', 'cloudflare'],
  'ia':            ['openai', 'anthropic', 'claude', 'chatgpt', 'gemini', 'huggingface', 'replicate', 'groq', 'perplexity'],
  'inteligencia artificial': ['openai', 'anthropic', 'claude', 'chatgpt', 'gemini', 'huggingface'],
  'codigo':        ['github', 'gitlab', 'bitbucket', 'stackoverflow', 'codepen', 'codesandbox', 'stackblitz'],
  'código':        ['github', 'gitlab', 'bitbucket', 'stackoverflow', 'codepen', 'codesandbox', 'stackblitz'],
  'video':         ['youtube', 'vimeo', 'twitch', 'loom'],
  'diseño':        ['figma', 'canva', 'dribbble', 'behance', 'framer'],
  'diseno':        ['figma', 'canva', 'dribbble', 'behance', 'framer'],
  'docs':          ['documentation', 'docs', 'readme', 'wiki', 'notion', 'confluence'],
  'documentacion': ['documentation', 'docs', 'readme', 'wiki', 'notion', 'confluence'],
  'documentación': ['documentation', 'docs', 'readme', 'wiki', 'notion', 'confluence'],
  'redes sociales':['twitter', 'instagram', 'facebook', 'linkedin', 'tiktok', 'reddit'],
  'email':         ['gmail', 'outlook', 'mail', 'inbox', 'hotmail'],
  'correo':        ['gmail', 'outlook', 'mail', 'inbox', 'hotmail'],
  'musica':        ['spotify', 'soundcloud', 'youtube music', 'apple music'],
  'música':        ['spotify', 'soundcloud', 'youtube music', 'apple music'],
  'compras':       ['amazon', 'mercadolibre', 'ebay', 'aliexpress', 'shopify'],
  'noticias':      ['reddit', 'hackernews', 'techcrunch', 'ycombinator'],
};

export function matchesQuery(q: string, tab: { title: string; url: string; summary?: string }): boolean {
  const lq = q.toLowerCase().trim();
  const text = `${tab.title} ${tab.url} ${tab.summary ?? ''}`.toLowerCase();

  if (text.includes(lq)) return true;

  const aliases = SYNONYMS[lq];
  if (aliases) {
    return aliases.some((alias) => text.includes(alias));
  }

  return false;
}
