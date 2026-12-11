export default defineNuxtRouteMiddleware((to, from) => {
  const cookie = useSignedIn()

  if (to.fullPath === '/settings' && !cookie.value) {
    return navigateTo('/login')
  }
  if ((to.fullPath === '/login' || to.fullPath === '/forget' )&& cookie.value) {
    return navigateTo('/')
  }
})