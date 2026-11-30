import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { CatalogItem, ItemSize } from '@/api/types'

type ItemPickerOptions = {
  items: CatalogItem[]
  maxQuantity: number
  quantityInPackage: (item: CatalogItem, variationId?: string | null) => number
  addFromCatalog: (item: CatalogItem, quantity: number, size?: ItemSize) => void
}

/**
 * The "Add items" modal: search saved items, choose a size if available, set quantity, and add.
 * Available items come first; unavailable ones are listed but can't be added. Quantity resets to 1
 * after each add, so adding again tops the package line up. Used inside the modal's content,
 * which mounts on open, so every opening starts fresh.
 */
export function useItemPicker({ items, maxQuantity, quantityInPackage, addFromCatalog }: ItemPickerOptions) {
  const [search, setSearch] = useState('')
  const [quantities, setQuantities] = useState<Record<number, number>>({})
  const [variations, setVariations] = useState<Record<number, string>>({})

  const term = search.trim().toLowerCase()
  const visible = useMemo(() => items
    .filter(item => !term || item.name.toLowerCase().includes(term) || (item.sku ?? '').toLowerCase().includes(term))
    .sort((a, b) => Number(b.inStock) - Number(a.inStock)), [items, term])

  return {
    search,
    setSearch,
    visible,
    isFiltered: Boolean(term),
    quantityFor: (item: CatalogItem) => quantities[item.id] ?? 1,
    setQuantityFor: (item: CatalogItem, value: number) => setQuantities(current => ({ ...current, [item.id]: value })),
    variationFor: (item: CatalogItem) => variations[item.id] ?? '',
    setVariationFor: (item: CatalogItem, variationId: string) => {
      setVariations(current => ({ ...current, [item.id]: variationId }))
      setQuantities(current => ({ ...current, [item.id]: 1 }))
    },
    inPackage: (item: CatalogItem, variationId?: string | null) => quantityInPackage(item, variationId),
    /** Room left before the package line hits the maximum. */
    roomFor: (item: CatalogItem) => {
      const sizes = item.sizes?.filter(size => size.id) ?? []
      const variationId = variations[item.id] || undefined
      if (sizes.length > 0 && !variationId) return 0
      return Math.max(maxQuantity - quantityInPackage(item, variationId), 0)
    },
    add: (item: CatalogItem) => {
      if (!item.inStock) return
      const sizes = item.sizes?.filter(size => size.id) ?? []
      const size = sizes.find(entry => entry.id === variations[item.id])
      if (sizes.length > 0 && !size) return
      const existing = quantityInPackage(item, size?.id)
      const quantity = Math.min(quantities[item.id] ?? 1, Math.max(maxQuantity - existing, 0))
      if (quantity < 1) return
      const already = existing > 0
      addFromCatalog(item, quantity, size)
      setQuantities(current => ({ ...current, [item.id]: 1 }))
      toast.success(already ? `${item.name}: ${existing + quantity} in the package` : `${quantity} × ${item.name}${size ? ` · ${size.name}` : ''} added`, { id: `picked-${item.id}-${size?.id ?? 'base'}` })
    },
  }
}
