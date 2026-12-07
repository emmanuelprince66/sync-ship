import type { CheckoutMethod } from '@/api/types'
import { Field } from '@/components/ui/Field'
import { Icon, type IconName } from '@/components/ui/Icon'
import PinMap from '@/components/ui/PinMap'
import { SelectField } from '@/components/ui/SelectField'
import { CustomerPickerModal } from '@/features/customers'
import { AddressAutocomplete } from '@/features/settings/components/shipping/AddressAutocomplete'
import { cn } from '@/lib/cn'
import { formatNaira } from '@/lib/format'
import type { CreateShipmentWizard } from '../../hooks/useCreateShipmentWizard'
import { StoreSourceNotice } from './StoreSourceNotice'

const options: { id: CheckoutMethod; icon: IconName; title: string; text: string; meta: string }[] = [
  { id: 'merchant', icon: 'user', title: 'Checkout for my customer', text: 'Enter the customer’s address, choose the delivery, and record what they’ve paid.', meta: 'Order is created now' },
  { id: 'customer', icon: 'link', title: 'Send customer a link', text: 'Your customer opens your store, enters their address, picks a delivery option, and pays for the products and delivery.', meta: 'Customer pays the full total' },
]

export function CheckoutMethodStep({ wizard }: { wizard: CreateShipmentWizard }) {
  const { method, setMethod, register, errors, total, stateOptions, hasStoreLink, pickup, showStoreItemsNote, customerPicker, pickCustomer, deliveryAddress, deliveryMap, registerLocation } = wizard
  return <div>
    <div className="mb-6"><div className="text-lg font-black text-[#0F3124]">Who will complete checkout?</div><div className="mt-1 text-xs text-[#7E8E86]">Choose how you want to confirm the address and delivery payment.</div></div>
    <div className="grid gap-4 md:grid-cols-2" role="radiogroup" aria-label="Checkout method">
      {options.map(item => <button type="button" role="radio" aria-checked={method === item.id} key={item.id} onClick={() => setMethod(item.id)} className={cn('relative rounded-2xl border-2 p-5 text-left transition', method === item.id ? 'border-[#529661] bg-[#F3F9F2]' : 'border-[#E0E8E3] hover:border-[#BDD4C3]')}>
        {method === item.id && <span className="absolute right-4 top-4 flex h-5 w-5 items-center justify-center rounded-full bg-[#529661] text-white"><Icon name="check" size={12} stroke={2.5}/></span>}
        <div className={cn('flex h-11 w-11 items-center justify-center rounded-xl', method === item.id ? 'bg-[#DDEFD9] text-[#3E7F4D]' : 'bg-[#F0F4F1] text-[#64776D]')}><Icon name={item.icon} size={21}/></div>
        <div className="mt-4 text-sm font-extrabold text-[#17382C]">{item.title}</div><div className="mt-2 text-xs leading-5 text-[#71837A]">{item.text}</div><div className="mt-4 flex items-center gap-1.5 text-[10px] font-extrabold text-[#477952]"><Icon name="card" size={14}/>{item.meta}</div>
      </button>)}
    </div>
    {method === 'merchant' && <div className="mt-6 rounded-2xl border border-[#DDE7E1] bg-[#FAFCFA] p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-extrabold text-[#17382C]"><Icon name="location" size={18}/>Customer delivery details</div>
        <button type="button" onClick={customerPicker.open} className="flex items-center gap-1.5 rounded-xl border border-[#DCE7E0] bg-white px-3 py-2 text-xs font-extrabold text-[#286B43] transition hover:border-[#529661]"><Icon name="users" size={16}/>Pick a saved customer</button>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Customer name" autoComplete="name" error={errors.customer?.name?.message} {...register('customer.name')}/>
        <Field label="Phone number" type="tel" autoComplete="tel" error={errors.customer?.phone?.message} {...register('customer.phone')}/>
        <div className="md:col-span-2"><Field label="Email address" type="email" autoComplete="email" placeholder="customer@email.com" hint="Delivery partners send tracking updates here" error={errors.customer?.email?.message} {...register('customer.email')}/></div>
        {/* Searching fills City and State below and pins the location, so it comes first (as in sink). */}
        <div className="md:col-span-2"><AddressAutocomplete label="Delivery address" placeholder="Start typing the delivery address..." hint="Pick a suggestion to fill the city and state." error={errors.customer?.address?.message} {...deliveryAddress}/></div>
        <PinMap className="md:col-span-2" {...deliveryMap}/>
        <Field label="City (optional)" autoComplete="address-level2" placeholder="e.g. Lekki" {...registerLocation('customer.city')}/>
        <SelectField label="State" options={stateOptions} {...registerLocation('customer.state')}/>
      </div>
      <div className="mt-4 flex items-start gap-2 rounded-xl bg-[#EAF5E9] p-3 text-[11px] leading-5 text-[#52705B]"><Icon name="building" size={16}/><span>Pickup address: <strong className="text-[#294C37]">{pickup.full}</strong> — from your business settings.</span></div>
      <CustomerPickerModal open={customerPicker.isOpen} onClose={customerPicker.close} onPick={pickCustomer}/>
    </div>}
    {method === 'customer' && <StoreSourceNotice wizard={wizard} className="mt-6"/>}
    {method === 'customer' && <div className="mt-6 rounded-2xl bg-[#F0F6EF] p-5">
      <div className="flex items-start gap-3"><div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-[#438352]"><Icon name="link" size={19}/></div><div><div className="text-xs font-extrabold text-[#234A31]">Your customer checks out on your store</div><div className="mt-1 text-[11px] leading-5 text-[#708276]">They’ll pay {formatNaira(total)} for the products plus the delivery option they choose. The order appears in Shipping &amp; tracking once they pay.</div></div></div>
      {!hasStoreLink && <div role="note" className="mt-4 flex items-start gap-2 rounded-xl bg-[#FFF8E8] p-3 text-[11px] leading-5 text-[#80662B]"><Icon name="clock" size={16}/><span>Your store link isn’t set up yet. Add it in Settings › Storefront before sending checkout links.</span></div>}
      {showStoreItemsNote && <div role="note" className="mt-4 flex items-start gap-2 rounded-xl bg-[#FFF8E8] p-3 text-[11px] leading-5 text-[#80662B]"><Icon name="clock" size={16}/><span>Checkout links can only include items listed on your storefront. Go back and pick listed items, or choose Checkout for my customer.</span></div>}
    </div>}
  </div>
}
