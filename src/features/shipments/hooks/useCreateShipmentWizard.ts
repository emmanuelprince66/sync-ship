import { zodResolver } from '@hookform/resolvers/zod'
import { useMemo, useRef, useState } from 'react'
import { useFieldArray, useForm, useWatch } from 'react-hook-form'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { errorMessage } from '@/api/auth'
import { useSettlementAccounts } from '@/api/banks'
import type { Customer } from '@/api/customers'
import { isLive } from '@/api/http'
import { useAddItem, useItems } from '@/api/items'
import { useBusinessSettings } from '@/api/settings'
import { useShipbubbleSettings, useShippingMethods } from '@/api/shipping-settings'
import { packageTotal, useCreateShipment, useDeliveryPartners, useShipmentRates } from '@/api/shipments'
import type { CatalogItem, CheckoutMethod, CreateShipmentResult, DeliveryPartner, ItemSize, PackageItem } from '@/api/types'
import type { IconName } from '@/components/ui/Icon'
import { useClipboard } from '@/hooks/useClipboard'
import { useDisclosure } from '@/hooks/useDisclosure'
import { usePermissions } from '@/hooks/usePermissions'
import { paths, settingsPath } from '@/routes/paths'
import { centroidByStateName, fetchAddressFromCoordinates, type AddressSuggestion } from '@/lib/address'
import { NIGERIAN_STATES } from '../constants'
import { emptyPackageItem, MAX_ITEM_QUANTITY, shipmentFormDefaults, shipmentFormSchema, type PackageItemValues, type PaymentMethodValue, type PaymentStatusValue, type ShipmentFormValues } from '../schemas'
import { shortAddress } from '../utils'
import { checkoutMessage, useCheckoutLink } from './useCheckoutLink'

export const WIZARD_STEPS = ['Package details', 'Checkout method', 'Delivery rate', 'Review'] as const
/** 1–4 are the wizard steps, 5 is the success screen. */
export type WizardStep = 1 | 2 | 3 | 4 | 5

/** How the order is delivered: Shipbubble quotes, the business's own rates (in-house), or sample data. */
export type DeliveryMode = 'shipbubble' | 'inhouse' | 'mock'

const toPackageItems = (products: PackageItemValues[]): PackageItem[] => products.map((product, index) => ({ id: index + 1, ...product }))

/** A saved item as a package line; a 0 weight stays blank so the default package weight applies. */
const lineFromCatalog = (item: CatalogItem, quantity: number, size?: ItemSize): PackageItemValues => ({
  name: item.name,
  quantity: String(quantity),
  amount: size?.price || item.price,
  weight: Number(item.weight) > 0 ? item.weight : '',
  productId: item.productId,
  catalogId: item.id,
  ...(size?.id ? { variationId: size.id, variationName: size.name } : {}),
})

/** The package line that came from this saved item, if any. */
const lineIndexFor = (products: PackageItemValues[], item: CatalogItem, variationId?: string) =>
  products.findIndex(line =>
    ((line.catalogId !== undefined && line.catalogId === item.id) || (Boolean(item.productId) && line.productId === item.productId)) &&
    (line.variationId ?? '') === (variationId ?? ''),
  )

const INHOUSE_COLORS = ['#286B43', '#3664E8', '#752DA8', '#D38A25', '#2A8C8C', '#E84855']

export const PAYMENT_STATUS_OPTIONS: { value: PaymentStatusValue; label: string; detail: string }[] = [
  { value: 'UNPAID', label: 'Not paid', detail: 'Customer pays later' },
  { value: 'PAID', label: 'Paid', detail: 'Paid in full' },
  { value: 'PARTIAL', label: 'Part paid', detail: 'Paid some of it' },
]

export const PAYMENT_METHOD_OPTIONS: { value: PaymentMethodValue; label: string; icon: IconName }[] = [
  { value: 'BANK', label: 'Bank transfer', icon: 'bank' },
  { value: 'CASH', label: 'Cash', icon: 'wallet' },
]

/** A state name from an address or a saved customer → the State list's own name ("Oyo State" → "Oyo", "Abuja"/"FCT" → "Federal Capital Territory"). */
const matchState = (name: string) => {
  const bare = name.replace(/\s+state$/i, '').trim().toLowerCase()
  if (!bare) return ''
  if (['fct', 'abuja', 'federal capital territory'].includes(bare)) return 'Federal Capital Territory'
  return (NIGERIAN_STATES as readonly string[]).find(item => item.toLowerCase() === bare) ?? ''
}

export function useCreateShipmentWizard() {
  const navigate = useNavigate()
  const live = isLive()
  const [step, setStep] = useState<WizardStep>(1)
  const [result, setResult] = useState<CreateShipmentResult | null>(null)
  const [checkoutLink, setCheckoutLink] = useState<string | null>(null)
  const { copied, copy } = useClipboard()
  const customerPicker = useDisclosure()

  const form = useForm<ShipmentFormValues>({ resolver: zodResolver(shipmentFormSchema), defaultValues: shipmentFormDefaults(), mode: 'onTouched' })
  const { control, register, setValue, getValues, trigger, handleSubmit, formState: { errors } } = form
  const { fields, append, remove, update } = useFieldArray({ control, name: 'products' })
  const { canManageItems } = usePermissions()
  /** "Add items" modal: pick saved items, or create a new one. */
  const itemPicker = useDisclosure()
  /** The real Add item form, opened from the picker; the saved item joins the package. */
  const newItemForm = useDisclosure()
  /** Package line being edited (name, value, weight, quantity), or null. */
  const [editIndex, setEditIndex] = useState<number | null>(null)
  const [products, method, customer, partnerId, payment] = useWatch({ control, name: ['products', 'method', 'customer', 'partnerId', 'payment'] })

  const itemsQuery = useItems()
  const addItem = useAddItem()
  const partnersQuery = useDeliveryPartners()
  const ratesMutation = useShipmentRates()
  const shipbubble = useShipbubbleSettings()
  const methodsQuery = useShippingMethods()
  const accountsQuery = useSettlementAccounts()
  const createShipment = useCreateShipment()
  const checkout = useCheckoutLink()
  const { data: settings } = useBusinessSettings()
  const pickupFull = settings?.shipping.location || ''
  const pickup = { label: settings?.shipping.business ? `${settings.shipping.business}${pickupFull ? `, ${shortAddress(pickupFull)}` : ''}` : shortAddress(pickupFull) || 'Your business address', full: [settings?.shipping.business, pickupFull].filter(Boolean).join(', ') || 'Add a pickup address in Settings › Shipping setup' }

  // Same switch as sink-inventory: an active Shipbubble connection books couriers, otherwise the business's own rates.
  const deliveryMode: DeliveryMode = !live ? 'mock' : shipbubble.data?.settings.isActive ? 'shipbubble' : 'inhouse'
  const isMerchant = method === 'merchant'
  const packageItems = toPackageItems(products)
  const quote = deliveryMode === 'shipbubble' && isMerchant ? ratesMutation.data : undefined

  /** In-house delivery rates shown in the same list as couriers; ids map back to shipping_id. */
  const inhouse = useMemo(() => {
    const methods = (methodsQuery.data ?? []).filter(item => item.visible)
    const rates: DeliveryPartner[] = methods.map((item, index) => ({ id: index + 1, name: item.location, full: item.location, initials: item.location.charAt(0).toUpperCase() || 'D', color: INHOUSE_COLORS[index % INHOUSE_COLORS.length], price: item.amount ?? 0, eta: item.description || 'Your own delivery', rating: '', tag: item.amount == null ? 'Price on request' : '' }))
    return { rates, methodIdFor: (id: number) => methods[id - 1]?.id }
  }, [methodsQuery.data])

  const rates = deliveryMode === 'shipbubble' ? (ratesMutation.data?.rates ?? []) : deliveryMode === 'inhouse' ? inhouse.rates : (partnersQuery.data ?? [])
  const ratesLoading = deliveryMode === 'shipbubble' ? ratesMutation.isPending : deliveryMode === 'inhouse' ? methodsQuery.isLoading || shipbubble.isLoading : partnersQuery.isLoading
  const ratesError = deliveryMode === 'shipbubble' ? ratesMutation.isError : deliveryMode === 'inhouse' ? methodsQuery.isError : partnersQuery.isError
  const partner = rates.find(item => item.id === partnerId) ?? rates[0]
  const deliveryFee = isMerchant ? (partner?.price ?? 0) : 0
  const total = packageTotal(packageItems)
  const orderTotal = total + deliveryFee
  const amountPaid = payment.status === 'PAID' ? orderTotal : payment.status === 'PARTIAL' ? Number(payment.amountPaid) || 0 : 0

  /** Checkout links open the storefront, which only serves available items listed on it. */
  const hasItemsNotOnStore = live && products.some(item => {
    const saved = item.productId ? (itemsQuery.data ?? []).find(entry => entry.productId === item.productId) : undefined
    return !item.productId || saved?.listed === false || saved?.inStock === false
  })

  /** Adds a saved item; one already in the package gets more of it instead of a second line. */
  const addFromCatalog = (item: CatalogItem, quantity = 1, size?: ItemSize) => {
    const current = getValues('products')
    const index = lineIndexFor(current, item, size?.id)
    if (index === -1) return append(lineFromCatalog(item, Math.min(quantity, MAX_ITEM_QUANTITY), size))
    const next = Math.min((Number(current[index].quantity) || 1) + quantity, MAX_ITEM_QUANTITY)
    setValue(`products.${index}.quantity`, String(next), { shouldDirty: true, shouldValidate: true })
  }
  const setQuantity = (index: number, quantity: number) =>
    setValue(`products.${index}.quantity`, String(Math.min(Math.max(Math.floor(quantity), 1), MAX_ITEM_QUANTITY)), { shouldDirty: true, shouldValidate: true })

  /** Live orders need saved products: typed items become products that stay off the storefront, reusing an identical one if it exists. */
  const saveTypedItems = async () => {
    if (!live) return true
    try {
      for (const [index, item] of getValues('products').entries()) {
        if (item.productId) continue
        const existing = (itemsQuery.data ?? []).find(saved => saved.productId && saved.name.toLowerCase() === item.name.toLowerCase() && Number(saved.price) === Number(item.amount) && Number(saved.weight) === Number(item.weight))
        const productId = existing?.productId ?? (await addItem.mutateAsync({ name: item.name, description: '', price: item.amount, weight: item.weight, image: '', available: true, listed: false })).productId
        setValue(`products.${index}.productId`, productId)
      }
      return true
    } catch (error) {
      toast.error(errorMessage(error, 'We couldn’t save your items. Please try again.'))
      return false
    }
  }

  /** Fetches Shipbubble quotes for the package and address, then preselects the first rate. */
  const requestLiveRates = () => {
    const values = getValues()
    ratesMutation.mutate(
      {
        products: toPackageItems(values.products).map(product => ({
          productId: product.productId as string,
          ...(product.variationId ? { variationId: product.variationId } : {}),
          quantity: Number(product.quantity) || 1,
        })),
        customer: { ...values.customer, email: values.customer.email.trim(), state: values.customer.state, city: values.customer.city.trim() || undefined },
        ...(values.note.trim() ? { note: values.note.trim() } : {}),
      },
      {
        onSuccess: data => {
          if (!data.rates.some(rate => rate.id === getValues('partnerId')) && data.rates[0]) setValue('partnerId', data.rates[0].id)
        },
        onError: error => toast.error(errorMessage(error, 'We couldn’t load delivery rates. Please try again.')),
      },
    )
  }

  const refreshRates = () => {
    if (deliveryMode === 'shipbubble') requestLiveRates()
    else if (deliveryMode === 'inhouse') methodsQuery.refetch()
    else partnersQuery.refetch()
  }

  /** Merchant flow: creates the order (Shipbubble or in-house) with the customer's payment. */
  const bookOrder = handleSubmit(
    async values => {
      if (!partner) return toast.error('Please select a delivery option')
      const inhouseMethodId = deliveryMode === 'inhouse' ? inhouse.methodIdFor(partner.id) : undefined
      if (deliveryMode === 'inhouse' && !inhouseMethodId) return toast.error('Please select a delivery rate')
      if (deliveryMode === 'inhouse' && !values.shippingDate) return toast.error('Choose the shipping date')
      try {
        const created = await createShipment.mutateAsync({
          ...values,
          paymentMethod: 'checkout',
          products: toPackageItems(values.products),
          quote,
          partnerId: partner.id,
          payment: {
            status: values.payment.status,
            method: values.payment.method,
            bankId: values.payment.bankId || undefined,
            amountPaid: values.payment.status === 'UNPAID' ? undefined : amountPaid,
          },
          inhouse: inhouseMethodId ? { shippingMethodId: inhouseMethodId, name: partner.full, fee: partner.price, shippingDate: values.shippingDate, note: values.note.trim() || undefined } : undefined,
        })
        setResult(created)
        setStep(5)
      } catch (error) {
        toast.error(errorMessage(error, 'We couldn’t create this order. Please try again.'))
      }
    },
    invalid => {
      toast.error('Please check the order details and try again.')
      if (invalid.products) setStep(1)
      else if (invalid.customer) setStep(2)
    },
  )

  /** Customer flow: builds the storefront checkout link the customer opens to buy and pay. */
  const createLink = () => {
    const link = checkout.buildLink(packageItems)
    if (!link) {
      // The link hook already explained a store that shows inventory instead of these items.
      if (checkout.hasStore && !checkout.servesItems) return
      toast.error('Set up your store link first so customers have somewhere to pay.', { action: { label: 'Open settings', onClick: () => navigate(settingsPath('Storefront')) } })
      return
    }
    setCheckoutLink(link)
    setStep(5)
  }

  const next = async () => {
    if (step === 1 && !(await trigger('products'))) return
    if (step === 2 && !isMerchant && hasItemsNotOnStore) return toast.error('Checkout links can only include items listed on your storefront.')
    if (step === 2 && isMerchant) {
      if (!(await trigger('customer'))) return
      if (!(await saveTypedItems())) return
      if (deliveryMode === 'shipbubble') requestLiveRates()
    }
    if (step === 4) {
      if (!isMerchant) return createLink()
      if (!(await trigger('payment'))) return
      return bookOrder()
    }
    setStep(current => (current + 1) as WizardStep)
  }

  const touch = { shouldDirty: true, shouldValidate: true } as const
  const clearPin = () => { setValue('customer.latitude', ''); setValue('customer.longitude', ''); setPinnedOnMap(false) }
  /** True when the merchant placed the pin on the map: editing the street text (flat, gate) then keeps it. */
  const [pinnedOnMap, setPinnedOnMap] = useState(false)
  const mapLookupRef = useRef(0)

  /** A pin dropped or dragged on the map: it is the delivery point; the address fills in only where empty. */
  const pinOnMap = async (latitude: number, longitude: number) => {
    setValue('customer.latitude', latitude.toFixed(6))
    setValue('customer.longitude', longitude.toFixed(6))
    setPinnedOnMap(true)
    const request = ++mapLookupRef.current
    const found = await fetchAddressFromCoordinates(latitude, longitude).catch(() => null)
    if (!found || request !== mapLookupRef.current) return
    if (!getValues('customer.address').trim()) setValue('customer.address', found.address || found.label, touch)
    if (!getValues('customer.city').trim() && found.city) setValue('customer.city', found.city, touch)
    const state = matchState(found.state)
    if (!getValues('customer.state') && state) setValue('customer.state', state, touch)
  }

  /**
   * sink's customer pick: name, phone and email from the profile when it has them; the delivery address,
   * city and state from the customer's saved (default) address, or emptied when there is none, so the
   * address is searched for. Still editable afterwards: an order can go somewhere else.
   */
  const pickCustomer = (saved: Customer) => {
    const address = saved.address
    for (const [key, value] of [['name', saved.name], ['phone', saved.phone], ['email', saved.email]] as const) if (value) setValue(`customer.${key}`, value, touch)
    setValue('customer.address', address?.address ?? '', touch)
    setValue('customer.city', address?.city ?? '', touch)
    const state = matchState(address?.state ?? '')
    if (state) setValue('customer.state', state, touch)
    // The saved point comes along when the customer has one (sink trusts it only as a pair).
    setValue('customer.latitude', address?.latitude && address.longitude ? address.latitude : '')
    setValue('customer.longitude', address?.latitude && address.longitude ? address.longitude : '')
    setPinnedOnMap(false)
  }

  /** sink's applyAddressSuggestion: the street line, city and state from the pick, and its coordinates pinned. */
  const pickAddress = (suggestion: AddressSuggestion) => {
    setValue('customer.address', suggestion.address || suggestion.label, touch)
    if (suggestion.city) setValue('customer.city', suggestion.city, touch)
    const state = matchState(suggestion.state)
    if (state) setValue('customer.state', state, touch)
    setValue('customer.latitude', suggestion.latitude)
    setValue('customer.longitude', suggestion.longitude)
    setPinnedOnMap(false)
  }

  const close = () => navigate(paths.dashboard)
  const back = () => (step === 1 ? close() : setStep(current => (current - 1) as WizardStep))

  const shareText = checkoutLink ? checkoutMessage(checkout.storeName, packageItems, checkoutLink) : ''
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  const needsStoreSwitch = live && !isMerchant && checkout.hasStore && !checkout.isLoading && !checkout.servesItems
  const canContinue =
    step === 1 ? products.length > 0 && products.every(item => item.name && Number(item.quantity) >= 1)
      : step === 3 ? (!isMerchant || (Boolean(partner) && !ratesLoading))
        : step === 4 && !isMerchant ? !checkout.isLoading && !needsStoreSwitch
          : true

  const primaryIcon: IconName = step === 4 ? (isMerchant ? 'truck' : 'link') : 'arrow'
  const primaryLabel = step === 4 ? (isMerchant ? (deliveryMode === 'shipbubble' ? 'Create order & book rider' : 'Create order') : 'Create checkout link') : 'Continue'

  const accounts = accountsQuery.data ?? []

  return {
    step,
    goToStep: (target: 1 | 2) => setStep(target),
    register,
    errors,
    // Package step
    fields,
    products,
    catalog: (itemsQuery.data ?? []).filter(item => item.inStock),
    /** Every saved item for the picker; unavailable ones show but can't be added. */
    allItems: itemsQuery.data ?? [],
    catalogLoading: itemsQuery.isLoading,
    catalogError: itemsQuery.isError,
    retryCatalog: () => itemsQuery.refetch(),
    itemPicker,
    addProduct: itemPicker.open,
    addFromCatalog,
    /** How many of this saved item the package already has (0 = none). */
    quantityInPackage: (item: CatalogItem, variationId?: string | null) => {
      const lines = products.filter(line =>
        ((line.catalogId !== undefined && line.catalogId === item.id) || (Boolean(item.productId) && line.productId === item.productId)) &&
        (variationId === null || (line.variationId ?? '') === (variationId ?? '')),
      )
      return lines.reduce((sum, line) => sum + (Number(line.quantity) || 1), 0)
    },
    setQuantity,
    maxQuantity: MAX_ITEM_QUANTITY,
    /** Attendants pick saved items and set quantities; creating items and editing lines is for super admins. */
    canCreateItems: canManageItems,
    canEditLines: canManageItems,
    newItemForm,
    openNewItem: () => { itemPicker.close(); newItemForm.open() },
    /** A just-created item goes straight into the package. */
    addCreatedItem: (item: CatalogItem) => { addFromCatalog(item, 1); toast.success(`${item.name} added to this package`) },
    editProduct: (index: number) => setEditIndex(index),
    lineEditor: {
      open: editIndex !== null,
      initial: editIndex !== null ? products[editIndex] ?? emptyPackageItem() : emptyPackageItem(),
      close: () => setEditIndex(null),
      save: (values: PackageItemValues) => {
        if (editIndex === null) return
        const current = products[editIndex]
        // A changed name, price or weight no longer matches the saved product, so it's saved again at booking.
        const changed = current.name !== values.name || current.amount !== values.amount || current.weight !== values.weight
        update(editIndex, { ...current, ...values, productId: changed ? undefined : current.productId, catalogId: changed ? undefined : current.catalogId, variationId: changed ? undefined : current.variationId, variationName: changed ? undefined : current.variationName })
        setEditIndex(null)
      },
    },
    removeProduct: remove,
    /** Each line's picture, from the saved item it came from ('' for typed or edited lines). */
    lineImage: (index: number) => {
      const catalogId = products[index]?.catalogId
      return catalogId === undefined ? '' : (itemsQuery.data ?? []).find(item => item.id === catalogId)?.image ?? ''
    },
    /** Package totals, live as quantities change. Lines without a weight use the default package weight. */
    packageSummary: {
      units: products.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0),
      weight: products.reduce((sum, item) => sum + (Number(item.weight) > 0 ? Number(item.weight) * (Number(item.quantity) || 1) : 0), 0),
      defaultWeightLines: products.filter(item => !(Number(item.weight) > 0)).length,
      value: total,
    },
    // Checkout method step
    method,
    setMethod: (value: CheckoutMethod) => setValue('method', value, { shouldDirty: true }),
    hasStoreLink: !live || checkout.hasStore,
    /** The store serves inventory products, so a checkout link for these items wouldn't work until it's switched. */
    storeSource: {
      needsSwitch: needsStoreSwitch,
      canSwitch: canManageItems,
      switching: checkout.switchingSource,
      switchToItems: checkout.showTheseItems,
      openItemsPage: () => navigate(paths.items),
    },
    showStoreItemsNote: hasItemsNotOnStore,
    pickup,
    customer,
    stateOptions: NIGERIAN_STATES,
    /** Delivery address search (sink's AddressAutocomplete), biased toward the Shipbubble pickup point. */
    deliveryAddress: {
      value: customer.address,
      hasCoordinates: Boolean(customer.latitude && customer.longitude),
      proximity: shipbubble.data?.settings.latitude && shipbubble.data.settings.longitude ? { latitude: shipbubble.data.settings.latitude, longitude: shipbubble.data.settings.longitude } : null,
      // Typing over the address drops the pinned point: a rider shouldn't go to the address that was replaced.
      // A map pin survives typing (the merchant is adding a flat number or landmark to it).
      onChange: (value: string) => { setValue('customer.address', value, { shouldDirty: true, shouldValidate: Boolean(errors.customer?.address) }); if (!pinnedOnMap) clearPin() },
      onSelect: pickAddress,
    },
    /** The draggable map under the address search (hidden when Google Maps isn't available). */
    deliveryMap: {
      latitude: customer.latitude,
      longitude: customer.longitude,
      fallbackCenter: centroidByStateName(customer.state, customer.city),
      onPin: pinOnMap,
      pinnedOnMap,
    },
    /** City and state edited by hand also drop the pinned point (the city centre is used instead). */
    registerLocation: (name: 'customer.city' | 'customer.state') => register(name, { onChange: clearPin }),
    customerPicker,
    pickCustomer,
    // Delivery rate step
    deliveryMode,
    rates,
    ratesLoading,
    ratesError,
    refreshRates,
    isLiveQuote: deliveryMode === 'shipbubble',
    partner,
    partnerId,
    selectPartner: (id: number) => setValue('partnerId', id, { shouldDirty: true }),
    dropoffLabel: isMerchant ? shortAddress(customer.address) : 'Added by customer',
    goToShippingSettings: () => navigate(settingsPath('Shipping setup')),
    // Review step
    payment,
    setPaymentStatus: (value: PaymentStatusValue) => setValue('payment.status', value, { shouldDirty: true }),
    setPaymentMethod: (value: PaymentMethodValue) => setValue('payment.method', value, { shouldDirty: true }),
    bankOptions: accounts.map(account => ({ id: account.id, label: `${account.bankName} · ${account.accountNumber}` })),
    banksLoading: accountsQuery.isLoading,
    needsShippingDate: deliveryMode === 'inhouse',
    total,
    deliveryFee,
    orderTotal,
    amountPaid,
    balance: Math.max(orderTotal - amountPaid, 0),
    isMerchant,
    // Footer
    canContinue,
    next,
    back,
    backLabel: step === 1 ? 'Cancel' : 'Back',
    primaryLabel,
    primaryIcon,
    isSubmitting: createShipment.isPending || addItem.isPending,
    close,
    // Success screen
    result,
    checkoutLink,
    copied,
    copyLink: async () => { if (checkoutLink) await copy(checkoutLink) },
    shareOnWhatsApp: () => window.open(`https://wa.me/?text=${encodeURIComponent(shareText)}`, '_blank', 'noopener'),
    canNativeShare,
    nativeShare: async () => {
      if (!checkoutLink || !canNativeShare) return
      // The link is already in the text; passing it as `url` too makes WhatsApp show it twice.
      try { await navigator.share({ text: shareText }) } catch { /* dismissed */ }
    },
    openLink: () => { if (checkoutLink) window.open(checkoutLink, '_blank', 'noopener') },
    trackShipment: () => navigate(paths.tracking),
  }
}

export type CreateShipmentWizard = ReturnType<typeof useCreateShipmentWizard>
