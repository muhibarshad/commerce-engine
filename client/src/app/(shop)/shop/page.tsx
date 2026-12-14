import { categoryServiceServer } from '@/services/categoryService.server';
import { productServiceServer } from '@/services/productService.server';
import { serverApiFetch } from '@/lib/utils/api-server';
import { Product } from '@/types/product';
import { ShopPageClient } from './ShopPageClient';

interface ShopPageProps {
  searchParams: Promise<{ section?: string; category?: string; off?: string }>;
}

/**
 * Fetch on the server exactly what the client's first query would fetch, so the
 * page renders with products straight away and React Query can reuse them.
 * (It used to fetch `?section=...`, which filtered on the product's own
 * `section` column and could show an empty or wrong list for 5 minutes.)
 */
async function fetchInitialProducts(
  section: string,
  category: string,
  off: boolean
): Promise<Product[] | undefined> {
  try {
    if (section === 'off' || off) {
      const res = await serverApiFetch('/products/off', {
        cache: 'force-cache',
        next: { revalidate: 60 },
      });
      const data: Product[] = res?.data?.data || [];
      return category ? data.filter((p) => p.category === category) : data;
    }
    if (section === 'best-sellers') {
      const data = await productServiceServer.getBestSellers();
      return category ? data.filter((p) => p.category === category) : data;
    }
    const params = new URLSearchParams();
    if (category) params.append('category', category);
    params.append('sort', '-id');
    return await productServiceServer.getAllProducts(`?${params.toString()}`);
  } catch {
    // Fall back to fetching in the browser
    return undefined;
  }
}

export default async function ShopPage({ searchParams }: ShopPageProps) {
  const { section = '', category = '', off } = await searchParams;

  const [categories, initialProducts] = await Promise.all([
    categoryServiceServer.getAllCategories().catch(() => []),
    fetchInitialProducts(section, category, off === 'true'),
  ]);

  return (
    <ShopPageClient
      initialCategories={categories}
      initialProducts={initialProducts}
      section={section}
    />
  );
}
