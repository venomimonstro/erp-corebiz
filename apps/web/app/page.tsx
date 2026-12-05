const capabilities = [
  {
    title:"Клиенты и продажи",
    text:"CRM, сделки, задачи, заказы и следующие действия в одном рабочем контуре."
  },
  {
    title:"Проекты и команда",
    text:"Проекты, Kanban-доски, сроки, чек-листы, обсуждения, учёт времени и клиентские согласования."
  },
  {
    title:"Доски идей",
    text:"Стикеры, схемы, фреймы и брейнштормы рядом с проектом — без отдельного сервиса."
  },
  {
    title:"Товары, закупки и склад",
    text:"Каталог, остатки, резервы, закупки, WMS и операционные сценарии для торговли."
  },
  {
    title:"Услуги и запись",
    text:"Расписание, сотрудники, ресурсы, абонементы и рабочие места сервисного бизнеса."
  },
  {
    title:"Финансы и управление",
    text:"Деньги, бюджеты, аналитика, отклонения и очередь решений для владельца."
  }
];

const industries=[
  "Студии и фитнес","Салоны красоты","Автосервисы","Розница и e-commerce",
  "B2B-торговля","Digital и IT","Склады и 3PL","Другой бизнес"
];

export default function HomePage() {
  return (
    <main className="public-page public-home">
      <header className="topbar public-topbar">
        <a className="public-logo" href="/" aria-label="CoreBiz">
          <span>COREBIZ</span>
          <small>BUSINESS OS</small>
        </a>
        <nav>
          <a href="#product">Возможности</a>
          <a href="#industries">Для бизнеса</a>
          <a href="#security">Безопасность</a>
          <a href="/login">Войти</a>
          <a className="public-nav-cta" href="/signup">Создать компанию</a>
        </nav>
      </header>

      <section className="hero public-hero">
        <div className="public-hero-copy">
          <span className="eyebrow">Облачная ERP/CRM для малого и среднего бизнеса</span>
          <h1>Вся компания в одном рабочем пространстве.</h1>
          <p>
            Продажи, проекты, задачи, клиенты, товары, склад, услуги и деньги.
            Выберите сферу бизнеса — CoreBiz соберёт подходящее рабочее пространство
            и проведёт по первому запуску.
          </p>
          <div className="actions">
            <a className="primary public-primary" href="/signup">Создать рабочее пространство</a>
            <a className="secondary" href="#product">Посмотреть возможности</a>
          </div>
          <div className="public-proof-row">
            <span>150 ₽ / активный пользователь / месяц</span>
            <span>Отдельные роли сотрудников</span>
            <span>Данные компаний изолированы</span>
          </div>
        </div>
        <div className="public-product-preview" aria-label="Пример рабочего пространства">
          <div className="preview-top">
            <span>Сегодня</span>
            <strong>Что требует внимания</strong>
          </div>
          <div className="preview-kpis">
            <article><small>Продажи</small><strong>12 заказов</strong><span>3 требуют действия</span></article>
            <article><small>Проекты</small><strong>8 активных</strong><span>2 срока сегодня</span></article>
            <article><small>Деньги</small><strong>План / факт</strong><span>контроль отклонений</span></article>
          </div>
          <div className="preview-board">
            {["Запланировано","В работе","Готово"].map((column,index)=>(
              <div key={column}>
                <strong>{column}</strong>
                <span className={"preview-card pc-"+index}>Рабочая задача</span>
                {index<2?<span className="preview-card">Следующий шаг</span>:null}
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="product" className="section public-section">
        <div className="public-section-heading">
          <span className="eyebrow">Одна система</span>
          <h2>Не склеивайте бизнес из CRM, задач, таблиц и десятка кабинетов.</h2>
          <p>
            Модули используют единые компании, пользователей, права, документы и
            финансовый контекст. Сотрудник видит только то, что нужно для его роли.
          </p>
        </div>
        <div className="grid public-capability-grid">
          {capabilities.map((capability,index) => (
            <article key={capability.title} className="card public-capability">
              <span>{String(index+1).padStart(2,"0")}</span>
              <h3>{capability.title}</h3>
              <p>{capability.text}</p>
            </article>
          ))}
        </div>
      </section>

      <section id="industries" className="section public-section public-industry-section">
        <div className="public-section-heading">
          <span className="eyebrow">Запуск под ваш процесс</span>
          <h2>Не пустая ERP после регистрации.</h2>
          <p>
            При создании компании вы выбираете направление. Система включает
            релевантные рабочие места и скрывает лишние разделы, которые мешают команде.
          </p>
        </div>
        <div className="public-industry-grid">
          {industries.map(item=><span key={item}>{item}</span>)}
        </div>
        <a className="public-text-link" href="/signup">Выбрать свой бизнес →</a>
      </section>

      <section className="section public-section public-work-section">
        <div className="public-section-heading">
          <span className="eyebrow">От идеи до результата</span>
          <h2>Проекты, WEEEK-подобные доски и брейнштормы — внутри ERP.</h2>
        </div>
        <div className="public-work-grid">
          <article>
            <span>01</span>
            <strong>Спланируйте</strong>
            <p>Проект, этапы, сроки, ответственные, бюджет и трудозатраты.</p>
          </article>
          <article>
            <span>02</span>
            <strong>Разложите работу</strong>
            <p>Kanban, WIP-лимиты, приоритеты, чек-листы и обсуждения карточек.</p>
          </article>
          <article>
            <span>03</span>
            <strong>Обсудите идеи</strong>
            <p>Whiteboard со стикерами, фигурами, стрелками и фреймами.</p>
          </article>
          <article>
            <span>04</span>
            <strong>Посчитайте результат</strong>
            <p>Фактическое время, результаты проекта и управленческие показатели.</p>
          </article>
        </div>
      </section>

      <section id="security" className="section public-section public-security-section">
        <div className="public-security-card">
          <div>
            <span className="eyebrow">Security by design</span>
            <h2>Доступ к бизнес-данным строится вокруг компании и роли пользователя.</h2>
          </div>
          <div className="public-security-points">
            <span>Tenant isolation и RLS в PostgreSQL</span>
            <span>MFA для привилегированных аккаунтов</span>
            <span>Сессионный и ролевой контроль</span>
            <span>Аудит критических действий</span>
            <span>Rate limits и защита мутаций браузера</span>
            <span>Резервное копирование и release-gates</span>
          </div>
        </div>
      </section>

      <section className="section public-final-cta">
        <span className="eyebrow">Запуск без долгого внедрения</span>
        <h2>Создайте компанию и начните с первого рабочего процесса.</h2>
        <p>
          CoreBiz стоит 150 ₽ в месяц за каждого активного пользователя компании.
          Сумма рассчитывается сервером перед оплатой; подключайте сотрудников и
          используйте только нужные вашему бизнесу рабочие места.
        </p>
        <div className="actions">
          <a className="primary public-primary" href="/signup">Начать работу</a>
          <a className="secondary" href="/login">Уже есть аккаунт</a>
        </div>
      </section>

      <footer className="public-footer">
        <a className="public-logo" href="/"><span>COREBIZ</span><small>BUSINESS OS</small></a>
        <span>Облачная система управления бизнесом</span>
      </footer>
    </main>
  );
}
