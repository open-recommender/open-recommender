// Backend only. Pass an order line from your checkout and products the buyer can access.
import type { OpenRecommender } from '@open-recommender/sdk'

interface Purchase {
  buyerId: string
  lineId: string
  productId: string
  paidAt: string
}

interface Product {
  id: string
  title: string
  inStock: boolean
}

export function shop(client: OpenRecommender) {
  return {
    recordPurchase(order: Purchase) {
      return client.track(order.buyerId, order.productId, {
        eventId: order.lineId,
        occurredAt: order.paidAt,
      })
    },
    async suggestedProducts(buyerId: string, catalog: ReadonlyMap<string, Product>) {
      const ids = await client.recommend(buyerId, { limit: 10 })
      return ids.flatMap((id) => {
        const product = catalog.get(id)
        return product?.inStock ? [product] : []
      })
    },
  }
}
