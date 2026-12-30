import { ResetPasswordForm } from "./ResetPasswordForm";

export const dynamic = "force-dynamic";

// Fristående sida (utanför (app)-gruppen, som /login): sätt nytt lösenord med
// en återställningslänk från `npm run user:reset-link`.
export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return <ResetPasswordForm token={typeof token === "string" ? token : ""} />;
}
