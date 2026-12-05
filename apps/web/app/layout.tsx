import type { Metadata } from "next";
import "./styles.css";

export const metadata: Metadata = {
  title: {
    default: "CoreBiz — облачная ERP/CRM для бизнеса",
    template: "%s · CoreBiz"
  },
  description:
    "Клиенты, продажи, проекты, задачи, товары, склад, услуги и финансы в едином облачном рабочем пространстве.",
  robots: {
    index: true,
    follow: true
  }
};

export default function RootLayout({
  children
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  );
}
