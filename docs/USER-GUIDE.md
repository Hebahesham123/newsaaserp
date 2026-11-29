# Green ERP: how to use the system (دليل الاستخدام)

## 1. Set it up once (Admin)

```mermaid
flowchart TD
    A[Sign up: the first account becomes the platform owner] --> B[Create a company]
    B --> C[Pick a plan / subscription]
    C --> D[Create merchants]
    D --> E[Create stores<br/>Platform = EasyOrders]
    E --> F[Connect EasyOrders<br/>API key + webhook secret]
    D --> G[Create warehouses]
    B --> H[Departments → Teams → Shifts]
    H --> I[Invite users and give each a role]
    I --> J[Set each user's data scope:<br/>which merchants / stores / warehouses they see]
    F --> K[Sync now: import existing orders]
    K --> L[Map products: Products → Unmapped]
```

## 2. The life of an order

```mermaid
flowchart LR
    subgraph Intake
      W[EasyOrders webhook / Sync] --> IMP[Imported]
      M[Manual order / Excel import] --> NEW[New]
    end
    IMP --> CHK{Duplicate / fraud /<br/>blacklist check}
    NEW --> CHK
    CHK -->|suspicious| REV[Pending review]
    CHK -->|ok| PA[Pending assignment]
    REV --> PA
    PA -->|auto or manual| AS[Assigned to an agent]
    AS --> C1[1st call] --> C2[2nd call] --> C3[3rd call]
    C1 & C2 & C3 -->|no answer| WA[WhatsApp confirmation]
    C1 & C2 & C3 -->|call me later| CB[Callback]
    C1 & C2 & C3 & WA & CB -->|yes| OK[Confirmed]
    C1 & C2 & C3 & WA & CB -->|refused| X[Cancelled + reason]
    OK --> RW[Ready for warehouse]
    RW --> PK[Pick → Pack]
    PK --> SH[Shipment / AWB to courier]
    SH --> DL{Delivered?}
    DL -->|yes| COD[COD collected → Settlement]
    DL -->|no| RT[Return / RTO → inspection → restock]
    OK -.->|status pushed| EO[(EasyOrders)]
    X -.->|status pushed| EO
    RW -.->|processing| EO
```

## 3. Who sees what

Two things decide what each person sees, and the database enforces both, not only the menu:

1. **Role → screens and actions.** A menu item appears only when the role has its permission. A Picker never
   sees Companies or Finance.
2. **Data scope → rows.** A user scoped to *Store A* sees only Store A's orders, even on screens they can open.
   Sensitive fields such as the customer's phone are masked unless the role is allowed to see them.

| Role | Opens daily | Their job |
|---|---|---|
| Company Admin | Dashboard, Users, Roles, Stores, Subscriptions | Set up, give access, watch KPIs |
| Operations Manager | Dashboard, Orders, Confirmation, Reports | Watch the pipeline end to end |
| Confirmation Team Leader | Confirmation (all), Orders, KPIs | Assign orders, watch agents' rates |
| Confirmation Agent | **Confirmation → My queue** | Call, confirm or cancel *their* orders |
| Customer Service | Customers, Tickets | Answer enquiries, raise tickets |
| Warehouse Manager | Inventory, Warehouse tasks | Stock, receiving, put-away |
| Picker / Packer | **Warehouse tasks** | Pick and pack lists |
| Shipping Manager / Follow-up | Shipments | Hand over to couriers, follow delays |
| Returns Agent | Returns | Inspect returned items |
| Accountant / Collection | Collections, Settlements, Invoices, Expenses | COD reconciliation, payouts |
| Reports Viewer | Reports | Read only |

To give someone exactly what they work on:
**Users → (user) → Roles** (pick one role), then **Data scope** (pick their merchants, stores or warehouse).
Use **Roles → Permission matrix** to remove anything a role should not have.

## 4. A confirmation agent's day

```mermaid
flowchart TD
    S[Log in] --> Q[Confirmation → My queue]
    Q --> O[Open the oldest order]
    O --> CALL[Call the customer; log the outcome]
    CALL -->|confirmed| E[Check address and products → Confirm]
    CALL -->|no answer| N[Log no answer → it comes back for call 2 / 3]
    CALL -->|later| CBK[Set a callback time]
    CALL -->|refused| CX[Cancel with a reason]
    E & N & CBK & CX --> Q
```

## 5. Daily checklist for the admin

- **Sync log**: no red rows. A red row means a store stopped delivering orders.
- **Products → Unmapped**: empty. Unmapped lines have no stock or cost.
- **Duplicates / Blacklist**: review flagged orders.
- **Approvals**: anything waiting on a second signature.
- **Subscriptions**: renewals coming up.

See `docs/EASYORDERS.md` for the EasyOrders connection steps.
