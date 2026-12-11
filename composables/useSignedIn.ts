// The session cookie is HttpOnly (2026-12-11): no script on the page can
// read it. Pages tell a signed-in visitor by the `userId` cookie, which
// carries nothing secret; the server still decides everything by the session.
export const useSignedIn = () => {
  const userId = useCookie('userId')
  return computed(() => {
    const value = userId.value
    return value && String(value) !== '0' ? String(value) : ''
  })
}
