import { zodResolver } from '@hookform/resolvers/zod'
import { useRef, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { errorMessage } from '@/api/auth'
import { useCreateCustomer, useUpdateCustomer, type Customer, type CustomerInput } from '@/api/customers'
import { NIGERIAN_STATES } from '@/features/shipments/constants'
import { customerSchema, GENDER_OPTIONS, NOTES_MAX_LENGTH, type CustomerValues } from '../schemas'
import { useCustomerPhoneLookup } from './useCustomerPhoneLookup'
import { centroidByStateName, fetchAddressFromCoordinates, type AddressSuggestion } from '@/lib/address'

const isFullDate = (value: string) => /^\d{4}-\d{2}-\d{2}/.test(value)

const toValues = (customer: Customer | null): CustomerValues => ({
  name: customer?.name ?? '',
  phone: customer?.phone ?? '',
  email: customer?.email ?? '',
  gender: customer?.gender === 'MALE' || customer?.gender === 'FEMALE' || customer?.gender === 'OTHER' ? customer.gender : '',
  // A date input can't show a year-less "MM-DD" birthday; it's kept as saved unless changed.
  dateOfBirth: customer && isFullDate(customer.dateOfBirth) ? customer.dateOfBirth.slice(0, 10) : '',
  notes: customer?.notes ?? '',
  address: customer?.address?.address ?? '',
  addressPhone: customer?.address?.phone ?? '',
  state: customer?.address?.state ?? '',
  city: customer?.address?.city ?? '',
  latitude: customer?.address?.latitude ?? '',
  longitude: customer?.address?.longitude ?? '',
})

const today = () => new Date().toISOString().slice(0, 10)

/** Sink's add/edit customer form: same fields, rules and payload, plus notes. Mounted per opening, so it starts from the saved values. */
/** A state from an address suggestion → the State list's own name ("Oyo State" → "Oyo"; FCT/Abuja → the list's FCT entry). */
const matchState = (name: string, states: readonly string[]) => {
  const bare = name.replace(/\s+state$/i, '').trim().toLowerCase()
  if (!bare) return ''
  const exact = states.find(item => item.toLowerCase() === bare)
  if (exact) return exact
  if (['fct', 'abuja', 'federal capital territory'].includes(bare)) return states.find(item => /federal|fct|abuja/i.test(item)) ?? ''
  return ''
}

export function useCustomerForm(customer: Customer | null, onClose: (saved?: Customer) => void) {
  const create = useCreateCustomer()
  const update = useUpdateCustomer()
  const form = useForm<CustomerValues>({ resolver: zodResolver(customerSchema), defaultValues: toValues(customer) })
  const { control, setValue, setError, formState } = form
  const [phone, state, city, notes] = useWatch({ control, name: ['phone', 'state', 'city', 'notes'] })
  const [street, latitude, longitude] = useWatch({ control, name: ['address', 'latitude', 'longitude'] })
  const clearPin = () => { setValue('latitude', ''); setValue('longitude', ''); setPinnedOnMap(false) }
  /** True when the pin was placed on the map: editing the street text (flat, gate) then keeps it. */
  const [pinnedOnMap, setPinnedOnMap] = useState(false)
  const mapLookupRef = useRef(0)

  /** A pin dropped or dragged on the map is the address point; street, state and city fill in only where empty. */
  const pinOnMap = async (lat: number, lng: number) => {
    setValue('latitude', lat.toFixed(6), { shouldDirty: true })
    setValue('longitude', lng.toFixed(6), { shouldDirty: true })
    setPinnedOnMap(true)
    const request = ++mapLookupRef.current
    const found = await fetchAddressFromCoordinates(lat, lng).catch(() => null)
    if (!found || request !== mapLookupRef.current) return
    const { getValues } = form
    if (!getValues('address').trim()) setValue('address', found.address || found.label, { shouldDirty: true, shouldValidate: true })
    const matched = matchState(found.state, NIGERIAN_STATES)
    if (!getValues('state') && matched) setValue('state', matched, { shouldDirty: true })
    if (!getValues('city').trim() && found.city) setValue('city', found.city, { shouldDirty: true })
  }
  const lookup = useCustomerPhoneLookup(phone, customer?.id)

  // A saved state the list doesn't know still has to show.
  const states: string[] = [...NIGERIAN_STATES]
  const stateOptions = [...(state && !states.includes(state) ? [state] : []), ...states].map(item => ({ value: item, label: item }))

  return {
    register: form.register,
    errors: formState.errors,
    isEditing: Boolean(customer),
    isSubmitting: create.isPending || update.isPending,
    genderOptions: customer ? [{ value: '', label: 'Not specified' }, ...GENDER_OPTIONS] : GENDER_OPTIONS,
    stateOptions,
    /** sink's customer address search: a pick fills street, state and city and pins the point; typing drops the pin. */
    addressField: {
      value: street,
      isPinned: Boolean(latitude && longitude),
      // A map pin survives typing (adding a flat number or landmark); a search pin doesn't.
      onChange: (value: string) => { setValue('address', value, { shouldDirty: true }); if ((latitude || longitude) && !pinnedOnMap) clearPin() },
      onSelect: (suggestion: AddressSuggestion) => {
        setValue('address', suggestion.address || suggestion.label, { shouldDirty: true, shouldValidate: true })
        const matched = matchState(suggestion.state, NIGERIAN_STATES)
        if (matched) setValue('state', matched, { shouldDirty: true })
        if (suggestion.city) setValue('city', suggestion.city, { shouldDirty: true })
        setValue('latitude', suggestion.latitude)
        setValue('longitude', suggestion.longitude)
        setPinnedOnMap(false)
      },
    },
    /** The draggable map under the street search (hidden when Google Maps isn't available). */
    addressMap: {
      latitude,
      longitude,
      fallbackCenter: centroidByStateName(state, city),
      onPin: pinOnMap,
      pinnedOnMap,
    },
    /** State and city edited by hand also drop the pin (the backend then has no wrong point to keep). */
    registerLocation: (name: 'state' | 'city') => form.register(name, { onChange: clearPin }),
    maxBirthDate: today(),
    notesCount: `${notes.length}/${NOTES_MAX_LENGTH}`,
    phoneMatches: lookup.matches,
    isCheckingPhone: lookup.isSearching,
    /** Copies an existing customer's details onto the form, only on request. */
    fillFrom: (match: Customer) => {
      const values = toValues(match)
      for (const key of Object.keys(values) as (keyof CustomerValues)[]) if (values[key]) setValue(key, values[key] as never, { shouldValidate: key === 'name' || key === 'phone' })
    },
    onSubmit: form.handleSubmit(async values => {
      const street = values.address.trim()
      // The backend requires a street once any address is sent.
      if ((values.city.trim() || values.state) && !street) return setError('address', { message: 'Street address is required when city/state is set' })
      if (customer?.address && !street) return setError('address', { message: 'The customer’s default address cannot be blank' })
      const input: CustomerInput = {
        name: values.name.trim(),
        phone: values.phone.trim(),
        email: values.email.trim(),
        gender: values.gender,
        // A year-less birthday the date input couldn't show is sent back unchanged.
        dateOfBirth: values.dateOfBirth || (customer && !isFullDate(customer.dateOfBirth) ? customer.dateOfBirth : ''),
        notes: values.notes.trim(),
        address: street
          ? { address: street, city: values.city.trim(), state: values.state, country: customer?.address?.country || 'Nigeria', phone: values.addressPhone.trim(), isDefault: customer?.address ? customer.address.isDefault : true, latitude: values.latitude, longitude: values.longitude }
          : undefined,
      }
      try {
        if (customer) {
          await update.mutateAsync({ id: customer.id, input })
          toast.success('Customer updated')
          onClose()
        } else {
          const saved = await create.mutateAsync(input)
          toast.success('Customer added')
          onClose(saved)
        }
      } catch (error) {
        toast.error(errorMessage(error, 'Could not save this customer.'))
      }
    }),
  }
}
