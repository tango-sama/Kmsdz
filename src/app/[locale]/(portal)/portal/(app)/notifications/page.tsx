import { notFound } from "next/navigation";
import { getPortalDict } from "@/i18n/portal";
import { isLocale } from "@/i18n/config";
import { requireActor } from "@/lib/auth/server";
import { listNotifications } from "@/lib/portal/notifications";
import { Empty, PageTitle } from "@/components/portal/bits";
import { NotificationList } from "@/components/portal/notification-list";

export default async function NotificationsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const me = await requireActor(locale);
  const t = getPortalDict(locale);
  const notes = await listNotifications(me);
  return (
    <>
      <PageTitle title={t.notes.title} />
      {notes.length ? <NotificationList notes={notes} locale={locale} t={t} /> : <Empty>{t.notes.empty}</Empty>}
    </>
  );
}
