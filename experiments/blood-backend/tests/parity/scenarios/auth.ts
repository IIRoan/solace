import { type Scenario, authKey } from "../harness"

export const auth: Scenario = {
  name: "auth",
  async run(world) {
    const ada = await world.account("ada")
    const [email, password] = [ada.email, authKey("ada")]
    await ada.get("/api/me")
    await ada.get("/api/user")
    await ada.get("/api/auth/get-session")
    await ada.get("/api/auth/list-sessions")
    await ada.get("/api/auth/list-accounts")
    const phone = world.guest()
    await phone.post("/api/auth/sign-in/email", { body: { email, password: authKey("wrong") }, label: "a wrong password" })
    await phone.post("/api/auth/sign-in/email", { body: { email, password: "plain password" }, label: "a raw password" })
    await phone.post("/api/auth/sign-in/email", { body: { email: "nobody@solace.test", password }, label: "an unknown account" })
    await phone.post("/api/auth/sign-in/email", { body: { email, password }, label: "a second device" })
    await phone.get("/api/me", { label: "me on the second device" })
    await ada.post("/api/auth/verify-password", { body: { password } })
    await ada.post("/api/auth/update-user", { body: { name: "Ada L" } })
    await ada.post("/api/auth/revoke-other-sessions", { body: {} })
    await phone.get("/api/me", { label: "me after being revoked" })
    await world.guest().post("/api/auth/sign-up/email", { body: { name: "Eve", email: world.email("eve"), password: authKey("eve") }, label: "sign up without an invite" })
    await world.guest().post("/api/auth/sign-up/email", { body: { name: "Ada", email, password }, label: "sign up twice" })
    await ada.post("/api/auth/sign-out", { body: {} })
    await ada.get("/api/me", { label: "me after signing out" })
  },
}
