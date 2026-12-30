// English is the source language; Arabic is a phrase map. Missing phrases fall back to English.
const AR = {
  'Dashboard': 'لوحة التحكم', 'Rentals': 'الإيجارات', 'Fleet': 'الأسطول', 'Customers': 'العملاء', 'Payments': 'المدفوعات',
  'Fines & Salik': 'المخالفات وسالك', 'Maintenance': 'الصيانة', 'Expenses': 'المصروفات', 'Reports': 'التقارير', 'Team': 'الفريق',
  'Settings': 'الإعدادات', 'Activity': 'سجل النشاط', 'Sign out': 'تسجيل الخروج', 'Operations': 'العمليات', 'Money': 'المالية', 'Admin': 'الإدارة',
  'Sign in': 'تسجيل الدخول', 'Create account': 'إنشاء حساب', 'Email': 'البريد الإلكتروني', 'Password': 'كلمة المرور', 'Full name': 'الاسم الكامل',
  'Try the demo': 'جرّب النسخة التجريبية', 'Demo mode': 'وضع العرض التجريبي', 'Exit demo': 'الخروج من العرض', 'View as': 'عرض بصفة',
  'Waiting for approval': 'بانتظار الموافقة', 'New': 'جديد', 'Save': 'حفظ', 'Cancel': 'إلغاء', 'Delete': 'حذف', 'Edit': 'تعديل', 'Close': 'إغلاق',
  'Search…': 'بحث…', 'Export CSV': 'تصدير CSV', 'Actions': 'إجراءات', 'Status': 'الحالة', 'Notes': 'ملاحظات', 'Date': 'التاريخ', 'Amount': 'المبلغ',
  'Total': 'الإجمالي', 'Balance': 'الرصيد', 'Paid': 'مدفوع', 'Deposit': 'التأمين', 'Car': 'السيارة', 'Customer': 'العميل', 'Plate': 'اللوحة',
  'Make': 'الشركة المصنعة', 'Model': 'الطراز', 'Year': 'السنة', 'Category': 'الفئة', 'Color': 'اللون', 'Daily rate': 'السعر اليومي',
  'Weekly rate': 'السعر الأسبوعي', 'Monthly rate': 'السعر الشهري', 'Odometer': 'عداد المسافة', 'Insurance expiry': 'انتهاء التأمين',
  'Registration expiry': 'انتهاء التسجيل', 'Plate code': 'رمز اللوحة', 'Plate number': 'رقم اللوحة', 'Emirate': 'الإمارة',
  'Phone': 'الهاتف', 'Nationality': 'الجنسية', 'ID / Passport no.': 'رقم الهوية / الجواز', 'ID expiry': 'انتهاء الهوية',
  'Licence no.': 'رقم الرخصة', 'Licence expiry': 'انتهاء الرخصة', 'Address': 'العنوان', 'Blacklisted': 'محظور', 'Type': 'النوع',
  'Individual': 'فرد', 'Company': 'شركة', 'New rental': 'إيجار جديد', 'Start': 'البداية', 'End': 'النهاية', 'Days': 'الأيام',
  'Extras': 'إضافات', 'Discount': 'خصم', 'VAT': 'ضريبة القيمة المضافة', 'Subtotal': 'المجموع الفرعي', 'Fuel out': 'الوقود عند التسليم',
  'Fuel in': 'الوقود عند الإرجاع', 'Odometer out': 'العداد عند التسليم', 'Odometer in': 'العداد عند الإرجاع',
  'Hand over car': 'تسليم السيارة', 'Return car': 'استلام السيارة', 'Cancel booking': 'إلغاء الحجز', 'Take payment': 'استلام دفعة',
  'Print contract': 'طباعة العقد', 'Method': 'طريقة الدفع', 'Kind': 'النوع', 'Reference': 'المرجع', 'Location': 'الموقع',
  'Admin fee': 'رسوم إدارية', 'Match to rentals': 'مطابقة مع الإيجارات', 'Vendor': 'المورّد', 'Cost': 'التكلفة', 'Description': 'الوصف',
  'Opened': 'تاريخ الفتح', 'Mark done': 'إنهاء', 'Role': 'الدور', 'Active': 'نشط', 'Activate': 'تفعيل', 'Deactivate': 'إيقاف',
  'Company name': 'اسم الشركة', 'TRN': 'الرقم الضريبي', 'Currency': 'العملة', 'VAT %': 'نسبة الضريبة %', 'Salik admin fee': 'رسوم سالك الإدارية',
  'Fine admin fee %': 'نسبة الرسوم على المخالفات %', 'Available': 'متاحة', 'Rented': 'مؤجرة', 'In maintenance': 'في الصيانة', 'Retired': 'خارج الخدمة',
  'Pick a car for this rental.': 'اختر سيارة لهذا الإيجار.',
  'This car is already booked for these dates. Pick another car or change the dates.': 'هذه السيارة محجوزة في هذه التواريخ. اختر سيارة أخرى أو غيّر التواريخ.',
  'booked': 'محجوز', 'active': 'جارٍ', 'returned': 'مُرجع', 'cancelled': 'ملغى', 'available': 'متاحة', 'rented': 'مؤجرة', 'maintenance': 'صيانة',
  'retired': 'خارج الخدمة', 'open': 'مفتوح', 'done': 'منجز', 'new': 'جديد', 'charged': 'محمّل على العميل', 'company': 'على الشركة',
  'unmatched': 'غير مطابق', 'paid': 'مدفوع', 'disputed': 'معترض عليه', 'payment': 'دفعة', 'refund': 'استرداد', 'deposit': 'تأمين',
  'deposit_return': 'إرجاع التأمين', 'cash': 'نقدًا', 'card': 'بطاقة', 'bank': 'تحويل بنكي', 'cheque': 'شيك', 'salik': 'سالك',
  'traffic': 'مخالفة مرورية', 'parking': 'مواقف', 'other': 'أخرى', 'service': 'خدمة دورية', 'repair': 'إصلاح', 'tyres': 'إطارات',
  'accident': 'حادث', 'inspection': 'فحص', 'admin': 'مدير النظام', 'manager': 'مدير', 'agent': 'موظف تأجير', 'accountant': 'محاسب',
  'staff': 'عضو فريق', 'Add person': 'إضافة شخص', 'No access': 'بلا صلاحية', 'Per person': 'حسب الشخص', 'Dashboard only': 'لوحة التحكم فقط', 'Copy sign-up link': 'نسخ رابط التسجيل', 'Cancel invite': 'إلغاء الدعوة', 'invited': 'مدعو', 'Invited, not signed up yet': 'مدعوون لم يسجلوا بعد', 'Sign-up link copied': 'تم نسخ رابط التسجيل', 'By role': 'حسب الدور', 'Access': 'الصلاحيات', 'View': 'عرض', 'Add & edit': 'إضافة وتعديل',
  'economy': 'اقتصادية', 'sedan': 'سيدان', 'suv': 'دفع رباعي', 'sports': 'رياضية', 'luxury': 'فاخرة', 'van': 'فان',
  'fuel': 'وقود', 'salary': 'رواتب', 'rent': 'إيجار', 'utilities': 'خدمات', 'insurance': 'تأمين', 'registration': 'تسجيل',
  'marketing': 'تسويق', 'office': 'مكتب', 'Revenue': 'الإيرادات', 'Collected': 'المحصّل', 'Unpaid': 'غير مدفوع', 'Outstanding': 'المستحق',
  'Utilisation': 'نسبة التشغيل', 'Cars out now': 'سيارات مؤجرة الآن', 'Due back today': 'إرجاع اليوم', 'Overdue': 'متأخر',
  'Pick-ups today': 'تسليم اليوم', 'Needs attention': 'يحتاج انتباه', 'Next 14 days': 'الأيام الـ14 القادمة', 'Recent activity': 'آخر النشاطات',
  'This month': 'هذا الشهر', 'Profit': 'الربح', 'Net': 'الصافي', 'Nothing here yet': 'لا توجد بيانات بعد', 'All': 'الكل',
  'Saved': 'تم الحفظ', 'Deleted': 'تم الحذف', 'Are you sure?': 'هل أنت متأكد؟', 'Yes, delete': 'نعم، احذف', 'Confirm': 'تأكيد',
  'Revenue by car': 'الإيرادات حسب السيارة', 'Monthly summary': 'الملخص الشهري', 'Month': 'الشهر', 'Rentals count': 'عدد الإيجارات',
  'Theme': 'المظهر', 'Language': 'اللغة', 'Board': 'لوحة', 'List': 'قائمة', 'Expires': 'ينتهي', 'Occurred': 'تاريخ الوقوع',
  'Who': 'المستخدم', 'Open': 'مفتوحة', 'Rental': 'الإيجار', 'Expenses ': 'المصروفات', 'What': 'العملية', 'When': 'الوقت', 'Read only': 'قراءة فقط', 'Forgot password?': 'نسيت كلمة المرور؟',
  'Import statement': 'استيراد كشف', 'Statement type': 'نوع الكشف', 'Authority': 'الجهة', 'Import and match': 'استيراد ومطابقة',
  'Detect from each row': 'تحديد تلقائي لكل سطر', 'Salik trips and Salik fines': 'رحلات ومخالفات سالك', 'Traffic fines (Police / RTA)': 'مخالفات مرورية (الشرطة / الهيئة)',
  'Parking fines': 'مخالفات المواقف', 'File (.xlsx or .csv)': 'ملف (.xlsx أو .csv)', 'Download a blank template': 'تنزيل نموذج فارغ',
  'Or paste rows from Excel (with the header row)': 'أو الصق الأسطر من Excel (مع سطر العناوين)', 'Columns': 'الأعمدة', 'ready': 'جاهز',
  'will be skipped': 'سيتم تخطيها', 'Times are read as Dubai time.': 'الأوقات بتوقيت دبي.', 'Details': 'التفاصيل', 'Black points': 'النقاط السوداء',
  'black points': 'نقاط سوداء', 'more rows': 'أسطر أخرى', 'added': 'أُضيفت', 'charged to customers': 'على العملاء', 'already in the system': 'موجودة مسبقاً',
  'No plate number': 'لا يوجد رقم لوحة', 'Date not understood': 'تاريخ غير مفهوم', 'No amount': 'لا يوجد مبلغ', 'No rows found.': 'لم يتم العثور على أسطر.',
  'Pasted rows': 'أسطر ملصقة', 'Plate (code and number together)': 'اللوحة (الرمز والرقم معاً)', 'Time': 'الوقت',
  'Taken from the file when it has a column for it': 'تؤخذ من الملف إن وُجد عمود لها',
};
Object.assign(AR, {"Alerts": "التنبيهات","Check-out / check-in": "تسليم / استلام","Check-out": "تسليم","Check-in": "استلام","Staff & custody": "حركة الموظفين والعهدة","Garage & maintenance": "الورشة والصيانة","Invoices": "الفواتير","Supplier bills": "فواتير الموردين","Vouchers": "السندات","Accounts": "الحسابات","Operational reports": "التقارير التشغيلية","Employees & suppliers": "الموظفون والموردون","Setup": "الإعداد","Reports": "التقارير","Branches": "الفروع","Departments": "الأقسام","Masters": "القوائم الأساسية","Tariff groups": "مجموعات التعرفة","Tariff cards": "بطاقات التعرفة","Employees": "الموظفون","Suppliers": "الموردون","Statement of account": "كشف حساب","Receivable": "مستحق القبض","Payable": "مستحق الدفع","As of": "حتى تاريخ","From": "من","To": "إلى","Print": "طباعة","Replace vehicle": "استبدال المركبة","Replace driver": "استبدال السائق","Extend or cut short": "تمديد أو تقصير","Cancel booking": "إلغاء الحجز","Reason": "السبب","Vehicle replacements": "استبدالات المركبات","Agreement history": "سجل العقد","Additional driver": "سائق إضافي","Pick-up branch": "فرع الاستلام","Return branch": "فرع الإرجاع","Km allowed per day": "الكيلومترات المسموحة يومياً","Extra km rate": "سعر الكيلومتر الإضافي","Extra km": "كيلومترات إضافية","Invoiced": "مفوتر","Tariff card": "بطاقة التعرفة","Over credit limit": "تجاوز حد الائتمان","Customer already owes": "على العميل مسبقاً","Scan QR": "مسح الرمز","Print QR labels": "طباعة ملصقات الرمز","New check card": "بطاقة فحص جديدة","Car": "السيارة","Readings": "القراءات","Damages": "الأضرار","Photos": "الصور","Signatures": "التواقيع","Next": "التالي","Back": "رجوع","Save check card": "حفظ بطاقة الفحص","Odometer": "عداد المسافة","Fuel": "الوقود","Check-list": "قائمة الفحص","exterior": "الخارج","interior": "الداخل","Customer signature": "توقيع العميل","Staff signature": "توقيع الموظف","Employee signature": "توقيع الموظف المستلم","Staff name": "اسم الموظف","Print check card": "طباعة بطاقة الفحص","Add damage": "إضافة ضرر","Severity": "الشدة","minor": "بسيط","major": "كبير","scratch": "خدش","dent": "انبعاج","crack": "شرخ","broken": "مكسور","missing": "مفقود","stain": "بقعة","burn": "حرق","Staff use (NRM)": "استخدام الموظفين","Custody": "عهدة","nrm": "استخدام الموظفين","custody": "عهدة","Employee": "الموظف","Purpose": "الغرض","Expected back": "موعد العودة المتوقع","Close movement": "إغلاق الحركة","History": "السجل","De-fleet": "إخراج من الأسطول","Insurance due": "تأمين مستحق","Registration due": "تسجيل مستحق","Service due": "صيانة مستحقة","Open damages": "أضرار مفتوحة","Mark repaired": "تم الإصلاح","QR labels": "ملصقات الرمز","Invoice charged fines": "فوترة المخالفات","Void": "إلغاء","Pay": "دفع","Payments": "المدفوعات","Receipts": "المقبوضات","Day summary": "ملخص اليوم","Daily business report": "تقرير الأعمال اليومي","Fleet utilisation": "استغلال الأسطول","Daily status grid": "جدول الحالة اليومية","Vehicle movement log": "سجل حركة المركبات","Missing mileage": "الكيلومترات المفقودة","Estimated revenue by car": "الإيراد المتوقع حسب السيارة","Estimated revenue by agreement": "الإيراد المتوقع حسب العقد","Agreements (incl. cancelled)": "العقود (مع الملغاة)","Receivables (age analysis)": "الذمم المدينة (تحليل الأعمار)","Payables (age analysis)": "الذمم الدائنة (تحليل الأعمار)","Tolls & mall parking": "التعرفة المرورية ومواقف المولات","Reconcile period": "تسوية الفترة","Reconcile": "تسوية","Change password": "تغيير كلمة المرور","Read passport or ID": "قراءة الجواز أو الهوية","Fill the form": "تعبئة النموذج","darb": "درب","mall_parking": "مواقف المولات","salik": "سالك","employee": "موظف","void": "ملغاة","Code": "الرمز","Name": "الاسم","Balance": "الرصيد","Credit": "آجل","Cash": "نقدي","Access matrix: what each role can do": "مصفوفة الصلاحيات","Branch": "الفرع","Department": "القسم","Changes": "التغييرات","See all alerts": "كل التنبيهات","Nothing needs attention": "لا شيء يحتاج انتباهك","Show zero balances": "إظهار الأرصدة الصفرية","Export CSV": "تصدير CSV"});
Object.assign(AR, { "Staff (handled by)": "الموظف المسؤول", "Pick the staff member who handles this car": "اختر الموظف المسؤول عن هذه السيارة", "Add your staff in Setup → Employees & suppliers.": "أضف الموظفين من الإعداد ← الموظفون والموردون." });
// Accounting (v3): only phrases that are not translated above
for (const [k, v] of Object.entries({"Accounting": "المحاسبة", "Journal entries": "قيود اليومية", "Journal entry": "قيد يومية", "Chart of accounts": "دليل الحسابات", "General ledger": "دفتر الأستاذ العام", "Financial statements": "القوائم المالية", "Fixed assets": "الأصول الثابتة", "Accounting setup": "إعداد المحاسبة", "Trial balance": "ميزان المراجعة", "Profit & loss": "الأرباح والخسائر", "Balance sheet": "الميزانية العمومية", "Cash flow": "التدفقات النقدية", "VAT return": "الإقرار الضريبي", "Double-entry books: every document posts a balanced journal entry.": "قيد مزدوج: كل مستند يُرحَّل كقيد يومية متوازن.", "New journal entry": "قيد يومية جديد", "Account": "الحساب", "Memo": "البيان", "Debit": "مدين", "Credit": "دائن", "Branch": "الفرع", "Add line": "إضافة سطر", "Remove line": "حذف السطر", "Balanced": "متوازن", "Difference": "الفرق", "Debits must equal credits.": "يجب أن يتساوى المدين والدائن.", "Save draft": "حفظ كمسودة", "Post": "ترحيل", "Send for approval": "إرسال للموافقة", "Approve": "موافقة", "Approve and post": "موافقة وترحيل", "Send back to draft": "إعادة إلى مسودة", "Send back": "إعادة", "Reverse": "عكس القيد", "Reversal": "قيد عكسي", "Reverses": "يعكس", "Reversed by": "عُكس بواسطة", "Made by": "أنشأه", "Approved by": "وافق عليه", "Posted": "رُحّل", "Sent for approval": "أُرسل للموافقة", "draft": "مسودة", "pending": "بانتظار الموافقة", "posted": "مُرحّل", "reversed": "معكوس", "Draft": "مسودة", "Made from": "مصدر القيد", "Manual entry": "قيد يدوي", "Rental agreement": "عقد إيجار", "Invoice": "فاتورة", "Customer payment": "دفعة عميل", "Supplier bill": "فاتورة مورد", "Expense": "مصروف", "Voucher": "سند", "Advance used": "استخدام دفعة مقدمة", "Employee fine": "مخالفة موظف", "Depreciation": "الإهلاك", "Asset disposal": "استبعاد أصل", "Manual entries": "القيود اليدوية", "Open": "فتح", "Details": "التفاصيل", "Reference": "المرجع", "Description": "الوصف", "Customer / supplier / employee": "عميل / مورد / موظف", "Supplier": "المورد", "Employee": "الموظف", "From": "من", "To": "إلى", "As at": "كما في", "All": "الكل", "Print": "طباعة", "Opening balance": "الرصيد الافتتاحي", "Opening": "افتتاحي", "Closing": "ختامي", "Pick an account, or a customer, supplier or employee": "اختر حسابًا أو عميلًا أو موردًا أو موظفًا", "No entries in this period": "لا توجد قيود في هذه الفترة", "Revenue": "الإيرادات", "Total revenue": "إجمالي الإيرادات", "Other income": "إيرادات أخرى", "Total other income": "إجمالي الإيرادات الأخرى", "Total expenses": "إجمالي المصروفات", "Net profit": "صافي الربح", "Net loss": "صافي الخسارة", "Assets": "الأصول", "Current assets": "الأصول المتداولة", "Total assets": "إجمالي الأصول", "Liabilities": "الخصوم", "Total liabilities": "إجمالي الخصوم", "Equity": "حقوق الملكية", "Profit of earlier years (not yet closed)": "أرباح سنوات سابقة (غير مقفلة)", "Profit this financial year": "ربح السنة المالية الحالية", "Total equity": "إجمالي حقوق الملكية", "Total liabilities and equity": "إجمالي الخصوم وحقوق الملكية", "Cash and bank at the start": "النقد والبنك في البداية", "Operating activities": "الأنشطة التشغيلية", "Investing activities": "الأنشطة الاستثمارية", "Financing activities": "الأنشطة التمويلية", "Net change in cash": "صافي التغير في النقد", "Cash and bank at the end": "النقد والبنك في النهاية", "Debits equal credits.": "المدين يساوي الدائن.", "Debits and credits differ!": "المدين لا يساوي الدائن!", "Assets equal liabilities plus equity.": "الأصول تساوي الخصوم وحقوق الملكية.", "Matches the cash and bank accounts.": "يطابق حسابات النقد والبنك.", "Out of balance by": "فرق غير متوازن بمقدار", "Box": "الخانة", "VAT": "ضريبة القيمة المضافة", "Net VAT payable": "صافي الضريبة المستحقة", "Net VAT refundable": "صافي الضريبة المستردة", "Run depreciation": "احتساب الإهلاك", "Run": "تشغيل", "Month": "الشهر", "Schedule": "جدول الإهلاك", "Sell or write off": "بيع أو شطب", "Sale amount": "مبلغ البيع", "Dispose": "استبعاد", "Cost": "التكلفة", "Residual value": "القيمة المتبقية", "Depreciated": "المُهلَك", "Book value": "القيمة الدفترية", "Purchased": "تاريخ الشراء", "Purchase date": "تاريخ الشراء", "Useful life (months)": "العمر الإنتاجي (بالأشهر)", "Depreciation starts": "بداية الإهلاك", "Depreciation already taken": "الإهلاك المتراكم السابق", "Asset account": "حساب الأصل", "Asset": "الأصل", "Options": "الخيارات", "Approval limit": "حد الموافقة", "Financial year starts in": "بداية السنة المالية", "Emirate for the VAT return": "الإمارة في الإقرار الضريبي", "Post documents without an entry": "ترحيل المستندات غير المرحّلة", "Accounting periods": "الفترات المحاسبية", "Closed": "مقفلة", "Close month": "إقفال الشهر", "Reopen": "إعادة فتح", "Reopen month": "إعادة فتح الشهر", "Closed by": "أقفلها", "Reopened by": "أعاد فتحها", "Periods & options": "الفترات والخيارات", "Posting accounts": "حسابات الترحيل", "Currencies": "العملات", "Used for": "يُستخدم لـ", "Code": "الرمز", "Name": "الاسم", "Arabic name": "الاسم بالعربية", "Type": "النوع", "Sub-type": "النوع الفرعي", "Heading": "عنوان رئيسي", "Can be posted to (not a heading)": "قابل للترحيل (ليس عنوانًا)", "Active": "نشط", "Bank name": "اسم البنك", "Account no. / IBAN": "رقم الحساب / IBAN", "asset": "أصل", "liability": "خصوم", "equity": "حقوق ملكية", "income": "إيرادات", "expense": "مصروفات", "Rate to the base currency": "السعر مقابل العملة الأساسية", "Rate": "السعر", "Currency": "العملة", "Exchange rate": "سعر الصرف", "Received into / paid from": "أُودع في / دُفع من", "Paid from": "دُفع من", "Paid from / received into": "دُفع من / أُودع في", "Cheque / transfer / card ref.": "مرجع الشيك / التحويل / البطاقة", "Expense account": "حساب المصروف", "Account (other side)": "الحساب المقابل", "Save as": "حفظ كـ", "Post now (or send for approval)": "ترحيل الآن (أو إرسال للموافقة)", "advance": "دفعة مقدمة", "money before an invoice": "مبلغ قبل الفاتورة", "Allocate": "تخصيص", "Allocated": "مخصص", "Allocated to": "مخصص إلى", "Left to allocate": "المتبقي للتخصيص", "Allocate to invoices": "تخصيص للفواتير", "Allocate to bills": "تخصيص لفواتير الموردين", "Fill oldest first": "تعبئة الأقدم أولًا", "Outstanding": "المستحق", "Open invoices of this customer": "الفواتير المفتوحة لهذا العميل", "Open bills of this supplier": "فواتير المورد المفتوحة", "Documents": "المستندات", "Attach a file": "إرفاق ملف", "No documents attached yet": "لا توجد مستندات مرفقة", "Print receipt": "طباعة الإيصال", "Cancel payment": "إلغاء الدفعة", "Cancel voucher": "إلغاء السند", "Reason": "السبب", "Note": "ملاحظة", "Received": "المقبوض", "Deposits held": "التأمينات المحتفظ بها", "Refunds": "المبالغ المستردة", "Advances not used yet": "دفعات مقدمة غير مستخدمة", "Receive payment": "استلام دفعة", "Not fully paid": "غير مدفوعة بالكامل", "Pay": "دفع", "Post or send for approval": "ترحيل أو إرسال للموافقة", "Approvals are off": "الموافقات متوقفة", "Above": "أعلى من", "unpaid": "غير مدفوعة", "part_paid": "مدفوعة جزئيًا", "paid": "مدفوعة", "cancelled": "ملغاة", "disposed": "مستبعد", "vouchers": "سندات", "journal entries": "قيود يومية", "documents posted": "مستندات رُحّلت", "assets": "أصول", "sent for approval": "أُرسل للموافقة", "The voucher is waiting for approval": "السند بانتظار الموافقة", "Waiting for someone else to approve.": "بانتظار موافقة شخص آخر.", "Fixed assets · vehicles": "الأصول الثابتة · المركبات", "vehicle": "مركبة", "furniture": "أثاث", "equipment": "معدات", "computer": "حاسوب", "leasehold": "تحسينات مستأجرة", "rent": "إيجار", "loan": "قرض", "deposit": "تأمين", "Approve vouchers and journal entries": "الموافقة على السندات والقيود", "Made by the system: correct, void or cancel the document and the entry follows.": "قيد آلي: عدّل المستند أو ألغِه وسيتبعه القيد."})) AR[k] ??= v;
// v3.2 VAT-inclusive prices
Object.assign(AR, { 'Price includes VAT': 'السعر شامل الضريبة', 'VAT added on top': 'الضريبة مضافة على السعر', 'No VAT': 'بدون ضريبة',
  'Amount and VAT typed separately': 'المبلغ والضريبة مُدخلان منفصلين', 'incl. VAT': 'شامل الضريبة', '+ VAT': '+ الضريبة', 'Before VAT': 'قبل الضريبة',
  'VAT check': 'فحص الضريبة', 'The price includes VAT': 'السعر شامل ضريبة القيمة المضافة', 'VAT is added on top of the price': 'تضاف الضريبة إلى السعر',
  'Wrong': 'خطأ', 'Check': 'للمراجعة', 'Fix': 'تصحيح', 'OK': 'سليم', 'Wrong or to check': 'خطأ أو للمراجعة', 'All transactions': 'كل المعاملات',
  'Documents': 'المستندات', 'VAT treatment': 'معاملة الضريبة', 'No VAT problems found': 'لا توجد أخطاء في الضريبة', 'Refresh': 'تحديث',
  'Activity log': 'سجل النشاط', 'Super admin': 'المشرف العام', 'Super admin only': 'للمشرف العام فقط', 'Only you can see this page': 'هذه الصفحة تظهر لك فقط',
  'Added': 'إضافة', 'Changed': 'تعديل', 'Deleted': 'حذف', 'Person': 'الشخص', 'Area': 'القسم', 'Before': 'قبل', 'After': 'بعد', 'Field': 'الحقل',
  'Existing customer': 'عميل حالي', 'New customer': 'عميل جديد', 'Existing supplier': 'مورّد حالي', 'New supplier': 'مورّد جديد', 'New supplier name': 'اسم المورّد الجديد', 'Supplier type': 'نوع المورّد', 'Price not set': 'السعر غير محدد', 'Price list': 'قائمة الأسعار', 'Car price': 'سعر السيارة', 'Price changed by hand': 'تم تغيير السعر يدويًا', 'Use list price': 'استخدم سعر القائمة', 'Not the list price': 'ليس سعر القائمة',
  'This car has no rental price yet. Type the daily rate for this booking.': 'لا يوجد سعر إيجار لهذه السيارة بعد. أدخل السعر اليومي لهذا الحجز.',
  'Car prices include VAT (default for new cars, tariff cards, invoices and expenses)': 'أسعار السيارات شاملة الضريبة (افتراضي للسيارات الجديدة وبطاقات التعرفة والفواتير والمصروفات)' });

// v3.5 Return & settle
Object.assign(AR, { 'Kilometers start': 'عداد الكيلومترات عند البداية', 'Kilometers end': 'عداد الكيلومترات عند النهاية', 'Km driven': 'الكيلومترات المقطوعة',
  'Odometer when the car goes out. Filled in from the car.': 'قراءة العداد عند خروج السيارة. تُعبأ من بيانات السيارة.',
  'Odometer when the car comes back. Leave empty until then.': 'قراءة العداد عند عودة السيارة. اتركها فارغة حتى ذلك الحين.',
  'Kilometers cannot be below 0.': 'لا يمكن أن تكون الكيلومترات أقل من 0.',
  'Enter the kilometers start before the kilometers end.': 'أدخل عداد البداية قبل عداد النهاية.',
  'Kilometers end cannot be lower than kilometers start': 'لا يمكن أن يكون عداد النهاية أقل من عداد البداية',
  "Kilometers start is lower than the car's odometer": 'عداد البداية أقل من عداد السيارة الحالي' });
// v3.9: super admin corrections of payments and days
Object.assign(AR, { 'Edit payment': 'تعديل الدفعة', 'Revoke payment': 'إلغاء الدفعة', 'Edit days': 'تعديل الأيام',
  'Edit payment (admin)': 'تعديل الدفعة (المسؤول)', 'Revoke payment (admin)': 'إلغاء الدفعة (المسؤول)',
  'Delete payment (admin)': 'حذف الدفعة (المسؤول)', 'Edit days (admin)': 'تعديل الأيام (المسؤول)',
  'Days charged': 'الأيام المحتسبة', 'Days set by an admin': 'الأيام حددها المسؤول', 'Days from the dates': 'الأيام حسب التواريخ',
  'Save changes': 'حفظ التعديلات', 'Was': 'كان', 'Balance after this': 'الرصيد بعد التعديل', 'Reason': 'السبب', 'Returned': 'تاريخ الإرجاع',
  'revoked': 'أُلغيت', 'Super admin only.': 'للمشرف العام فقط.', 'Admins only.': 'للمسؤولين فقط.', 'Handed over at': 'وقت التسليم', 'Return due': 'موعد الإرجاع',
  'The rental days are counted from this moment.': 'تُحتسب أيام الإيجار من هذه اللحظة.', 'Return due must be after the handover.': 'يجب أن يكون موعد الإرجاع بعد التسليم.' });
Object.assign(AR, { 'Return & settle': 'استلام السيارة والتسوية', 'Settle up': 'تسوية الحساب', 'Save payment': 'حفظ الدفعة',
  'Payment received now': 'المبلغ المستلم الآن', 'Paid by': 'طريقة الدفع', 'Leave 0 if the customer pays later.': 'اتركه 0 إذا كان العميل سيدفع لاحقاً',
  'Take what is owed from the deposit': 'خصم المبلغ المستحق من التأمين', 'Deposit to give back': 'التأمين المُعاد للعميل',
  'Deposit given back by': 'طريقة إعادة التأمين', 'Deposit held': 'التأمين المحتجز', 'Customer pays you': 'العميل يدفع لك',
  'You give the customer': 'تعطي العميل', 'Still owed after this': 'المتبقي بعد ذلك', 'Returned – unpaid': 'مُعادة – غير مسددة',
  'Taken from the deposit': 'مخصوم من التأمين', 'Used to pay the balance': 'استُخدم لسداد الرصيد',
  'The deposit given back is more than the deposit held.': 'التأمين المُعاد أكبر من التأمين المحتجز.',
  'The car is marked as returned, but the payment was not saved': 'تم تسجيل استلام السيارة، لكن لم تُحفظ الدفعة',
  'Press the button again to retry the payment.': 'اضغط الزر مرة أخرى لإعادة محاولة الدفع.',
  'Someone with access to Payments takes the payment afterwards.': 'يستلم الدفعة لاحقاً شخص لديه صلاحية المدفوعات.' });

Object.assign(AR, { 'Fines and Tolls': 'المخالفات والرسوم', 'All cars': 'كل السيارات', 'Fines': 'المخالفات', 'Tolls': 'الرسوم', 'Tolls (Salik, Darb, parking)': 'الرسوم (سالك، درب، المواقف)',
  'Customers who had this car': 'العملاء الذين استأجروا هذه السيارة', 'On rent now': 'مؤجرة الآن', 'On rent to': 'مؤجرة إلى', 'Had the car': 'فترة الاستئجار',
  'All customers': 'كل العملاء', 'No customer': 'بدون عميل', 'Not charged to anyone yet': 'لم تُحمَّل على أحد بعد', 'by date, not charged yet': 'حسب التاريخ، لم تُحمَّل بعد',
  'No rental at that time': 'لا يوجد إيجار في ذلك الوقت', 'Car name or plate, e.g. Sonata or 12345': 'اسم السيارة أو رقم اللوحة، مثل سوناتا أو 12345',
  'Type a car name or plate, pick the car, and print its fines and tolls with the customer who had it each time.': 'اكتب اسم السيارة أو رقم اللوحة، اختر السيارة، واطبع مخالفاتها ورسومها مع اسم العميل في كل مرة.',
  'fines & tolls': 'مخالفات ورسوم', 'customers had this car': 'عملاء استأجروا هذه السيارة', 'cars match': 'سيارات مطابقة', 'No car matches': 'لا توجد سيارة مطابقة',
  'All cars, most fines first. Type to narrow the list.': 'كل السيارات، الأكثر مخالفات أولاً. اكتب لتضييق القائمة.', 'Show fines': 'عرض المخالفات', 'All dates': 'كل التواريخ',
  'Fines only': 'المخالفات فقط', 'Tolls only': 'الرسوم فقط', 'Fines and tolls': 'المخالفات والرسوم', 'Fines & tolls': 'المخالفات والرسوم', 'Not invoiced': 'غير مفوترة',
  'Nobody has rented this car yet': 'لم يستأجر أحد هذه السيارة بعد', 'No fines or tolls for this car': 'لا توجد مخالفات أو رسوم لهذه السيارة', 'Showing': 'المعروض',
  'Prepared by': 'أعدّه', 'Clear': 'مسح', 'now': 'الآن', 'Agreements': 'العقود',
  'The customer is the one the fine is charged to. A fine not charged yet shows the agreement that had the car at that date and time; press Match to rentals on Fines & Salik to charge it.': 'العميل هو من حُمّلت عليه المخالفة. المخالفة غير المحمّلة بعد تُظهر العقد الذي كانت السيارة عليه في ذلك التاريخ والوقت؛ اضغط مطابقة مع الإيجارات في صفحة المخالفات وسالك لتحميلها.' });
// v3.13 Salik and Darb price per crossing
Object.assign(AR, { 'darb': 'درب', 'mall_parking': 'مواقف المول', 'Salik price per crossing': 'سعر سالك لكل عبور', 'Darb price per crossing': 'سعر درب لكل عبور',
  'Salik price per crossing (this customer)': 'سعر سالك لكل عبور (لهذا العميل)', 'Darb price per crossing (this customer)': 'سعر درب لكل عبور (لهذا العميل)',
  'Salik price per crossing (company)': 'سعر سالك لكل عبور (الشركة)', 'Darb price per crossing (company)': 'سعر درب لكل عبور (الشركة)',
  'per crossing': 'لكل عبور', 'crossings': 'عبور', 'agreement price': 'سعر العقد', 'customer price': 'سعر العميل', 'car price': 'سعر السيارة', 'company price': 'سعر الشركة',
  'Company price': 'سعر الشركة', 'Real toll + admin fee': 'الرسم الفعلي + الرسوم الإدارية', 'real toll': 'الرسم الفعلي', 'admin fee': 'الرسوم الإدارية',
  'Add Salik or Darb': 'إضافة سالك أو درب', 'Edit Salik or Darb': 'تعديل سالك أو درب', 'This row is on invoice': 'هذا السطر في الفاتورة', 'the invoice changes by the difference.': 'تتغير الفاتورة بالفرق.', 'Enter the total (more than 0)': 'أدخل الإجمالي (أكثر من 0)', 'Tick the rows to delete.': 'حدد الأسطر المراد حذفها.', 'Update Salik & Darb prices': 'تحديث أسعار سالك ودرب', 'tolls updated': 'رسوم تم تحديثها',
  'Salik & Darb not invoiced': 'سالك ودرب غير مفوترة', 'Salik & Darb by customer and car': 'سالك ودرب حسب العميل والسيارة', 'Charged incl. VAT': 'المحصل شامل الضريبة',
  'Total incl. VAT': 'الإجمالي شامل الضريبة', 'Total charged': 'إجمالي المحصل', 'Toll / fine': 'الرسم / المخالفة', 'Price per crossing': 'السعر لكل عبور',
  'Customer pays': 'يدفع العميل', 'invoiced on return': 'تُفوتر عند الإرجاع', 'Fines & parking': 'المخالفات والمواقف', 'not invoiced yet': 'لم تُفوتر بعد',
  'Number of crossings': 'عدد مرات العبور', 'Date and time of the crossing': 'تاريخ ووقت العبور', 'Toll per crossing (what Salik or Darb charged)': 'الرسم لكل عبور (حسب سالك أو درب)',
  'The crossing must be inside the rental period of this agreement.': 'يجب أن يكون العبور ضمن فترة هذا العقد.', 'Added by hand on the agreement': 'أضيف يدويًا على العقد',
  'Fee': 'الرسوم', 'toll + fee': 'الرسم + الرسوم' });
// v3.14: fines at Take payment
Object.assign(AR, { 'Fines amount': 'مبلغ المخالفات', 'This amount includes VAT': 'هذا المبلغ يشمل ضريبة القيمة المضافة', 'Invoiced': 'مفوتر',
  'Recorded fines': 'مخالفات مسجلة', 'Customer pays now': 'يدفع العميل الآن', 'Rental total': 'إجمالي الإيجار', 'Total with fines': 'الإجمالي مع المخالفات',
  'Pick the fines or enter the amount': 'اختر المخالفات أو أدخل المبلغ',
  'Recorded in Fines & Salik for this agreement, not invoiced yet': 'مسجلة في المخالفات وسالك لهذا العقد ولم تُفوتر بعد',
  'Only for charges not in the list above (not recorded in Fines & Salik).': 'فقط للرسوم غير الموجودة في القائمة أعلاه (غير مسجلة في المخالفات وسالك).',
  'Salik, Darb, parking or traffic fines the customer pays now.': 'سالك أو درب أو المواقف أو المخالفات المرورية التي يدفعها العميل الآن.',
  'The fines are invoiced on this agreement and paid now, so they are added to its total. Recorded fines paid here are not invoiced again on return.': 'تُفوتر المخالفات على هذا العقد وتُدفع الآن، فتُضاف إلى إجماليه. المخالفات المسجلة المدفوعة هنا لا تُفوتر مرة أخرى عند الإرجاع.' });
// v3.15: correct the return time
// v3.23 Edit price of a returned agreement
Object.assign(AR, { 'Clear balance': 'تصفية الرصيد', 'Clear balance (super admin)': 'تصفية الرصيد (المشرف العام)', 'Rental income': 'إيراد الإيجار', 'Edit price (admin)': 'تعديل السعر (المسؤول)', 'Edit price': 'تعديل السعر', 'Save new price': 'حفظ السعر الجديد',
  'End the earlier settlement': 'إلغاء التسوية السابقة', 'New total': 'الإجمالي الجديد', 'Paid after this': 'المدفوع بعد ذلك',
  'Deposit held after this': 'التأمين المحتجز بعد ذلك', 'payment(s) revoked': 'دفعة ملغاة', 'Kept': 'تبقى',
  'No payments to revoke on this agreement.': 'لا توجد دفعات لإلغائها في هذا العقد.', 'allocated to invoices': 'مخصصة لفواتير' });
Object.assign(AR, { 'Correct return time (admin)': 'تصحيح وقت الإرجاع (المسؤول)', 'Correct return time': 'تصحيح وقت الإرجاع',
  'Use planned end': 'استخدم نهاية العقد', 'Planned end': 'نهاية العقد', 'Return time corrected': 'تم تصحيح وقت الإرجاع',
  'Returned after the planned end': 'أُرجعت بعد نهاية العقد', 'day(s) charged': 'يوم/أيام محسوبة',
  'If the car came back earlier, put the real return time.': 'إذا أُرجعت السيارة قبل ذلك، أدخل وقت الإرجاع الفعلي.',
  'Days typed by an admin are replaced by the days counted from the dates.': 'الأيام التي أدخلها المسؤول تُستبدل بالأيام المحسوبة من التواريخ.' });

// v3.16: expenses with supplier and invoice no., searchable pickers, DD-MM-YYYY dates, edit and duplicate journal entries, statement of account
Object.assign(AR, { 'Main Account': 'الحساب الرئيسي', 'Invoice no.': 'رقم الفاتورة', 'Expense': 'المصروف', 'Expense account': 'حساب المصروف',
  'The number on the supplier\'s invoice or receipt.': 'الرقم المكتوب على فاتورة المورّد أو الإيصال.',
  'What the money was spent on, for example 5200 · Fuel.': 'على ماذا صُرف المبلغ، مثلاً 5200 · الوقود.',
  'Type the plate, make or model to find the car.': 'اكتب رقم اللوحة أو الشركة أو الطراز للعثور على السيارة.',
  'Empty: posts to the account for its category': 'فارغ: يُقيد على حساب فئته', 'Type to search…': 'اكتب للبحث…', 'No match': 'لا توجد نتيجة',
  'Pick a date': 'اختر تاريخًا', 'Type the date as DD-MM-YYYY, for example 14-12-2026.': 'اكتب التاريخ بصيغة يوم-شهر-سنة، مثلاً 14-12-2026.',
  'Duplicate': 'نسخ القيد', 'Edit posted entry': 'تعديل قيد مُرحّل', 'Reason for the change': 'سبب التعديل', 'Save changes': 'حفظ التعديلات',
  'For example: amount typed wrong, should be 205': 'مثلاً: المبلغ مكتوب خطأ، الصحيح 205',
  'Saving reverses': 'عند الحفظ يُعكس القيد', 'and posts the changed entry with a new number. Both stay in the ledger and the activity log, and debits still equal credits.': 'ويُرحّل القيد المعدّل برقم جديد. يبقى الاثنان في دفتر الأستاذ وسجل النشاط، وتبقى المدينة مساوية للدائنة.',
  'A copy of': 'نسخة من', 'Check the date and amounts, then save it as a new entry.': 'راجع التاريخ والمبالغ ثم احفظه كقيد جديد.',
  'Edited version of': 'نسخة معدّلة من', 'Replaced by the edited entry': 'استُبدل بالقيد المعدّل',
  'As an admin you can edit a posted manual entry: it is reversed and the changed entry is posted with a new number.': 'بصفتك مديرًا يمكنك تعديل قيد يدوي مُرحّل: يُعكس ويُرحّل القيد المعدّل برقم جديد.',
  'Car not in the list (typed by hand)': 'سيارة غير موجودة في القائمة (تُكتب يدويًا)', 'typed by hand': 'مكتوبة يدويًا',
  'Statement of account': 'كشف الحساب', 'Grand total': 'الإجمالي العام', 'Opening': 'الرصيد الافتتاحي', 'Closing': 'الرصيد الختامي',
  'Balances are debits minus credits: a minus sign is a credit balance (income, money owed to others). Click an account to open its ledger.': 'الأرصدة = المدين ناقص الدائن: الإشارة السالبة رصيد دائن (إيرادات، مبالغ مستحقة للغير). اضغط على الحساب لفتح دفتره.' });
// v3.17: rentals without VAT
Object.assign(AR, { 'Rental without VAT': 'إيجار بدون ضريبة', 'Rental VAT %': 'ضريبة الإيجار %',
  '0 = rental agreements without VAT. Used for new agreements only.': '0 = عقود إيجار بدون ضريبة. تُستخدم للعقود الجديدة فقط.',
  'For invoices (fines admin fee, damage), bills and expenses.': 'للفواتير (رسوم إدارة المخالفات، الأضرار) وفواتير الموردين والمصروفات.' });


// v3.18 main accounts and sub-accounts
Object.assign(AR, { 'Main account (parent)': 'الحساب الرئيسي (الأب)', 'Classification': 'التصنيف المحاسبي', 'Classification heading': 'عنوان تصنيف',
  'Leave empty to make this a Main Account. Pick a main account to make this a Sub-Account under it: its balance then counts in the main account.': 'اتركه فارغًا ليكون هذا حسابًا رئيسيًا. اختر حسابًا رئيسيًا ليصبح هذا حسابًا فرعيًا تحته، ويُضاف رصيده إلى الحساب الرئيسي.',
  'How the account is treated in the trial balance, balance sheet and income statement. A sub-account takes the classification of its main account.': 'كيف يُعامل الحساب في ميزان المراجعة والميزانية العمومية وقائمة الدخل. الحساب الفرعي يأخذ تصنيف حسابه الرئيسي.',
  'Transactions can be posted to this account': 'يمكن ترحيل القيود إلى هذا الحساب',
  'Classification heading (statements list the accounts under it directly)': 'عنوان تصنيف (القوائم المالية تعرض الحسابات تحته مباشرة)',
  'Add sub-account': 'إضافة حساب فرعي', 'posted directly': 'مُرحّل عليه مباشرة', 'Show': 'العرض',
  'Main accounts and sub-accounts': 'الحسابات الرئيسية والفرعية', 'Main accounts only': 'الحسابات الرئيسية فقط',
  'Any account can be a Main Account: add Sub-Accounts under it with the + button. A main account shows the total of its sub-accounts, in the statements too. The classification (asset, liability, equity, income or expense) is set on the main account and its sub-accounts follow it.': 'أي حساب يمكن أن يكون حسابًا رئيسيًا: أضف تحته حسابات فرعية بزر +. يعرض الحساب الرئيسي مجموع حساباته الفرعية، وكذلك في القوائم المالية. التصنيف (أصل، خصوم، حقوق ملكية، إيرادات، مصروفات) يُحدد في الحساب الرئيسي وتتبعه حساباته الفرعية.',
  'An account with entries cannot be deleted: make it inactive instead.': 'لا يمكن حذف حساب عليه قيود: اجعله غير نشط بدلًا من ذلك.',
  'Main accounts in bold show the total of their sub-accounts; the total at the bottom counts each amount once.': 'الحسابات الرئيسية بالخط العريض تعرض مجموع حساباتها الفرعية، والإجمالي في الأسفل يحسب كل مبلغ مرة واحدة.',
  'This main account has sub-accounts: move or delete them first.': 'هذا الحساب الرئيسي له حسابات فرعية: انقلها أو احذفها أولًا.' });
// v3.21: operational cars
Object.assign(AR, { 'Operational cars': 'سيارات التشغيل', 'Operational car': 'سيارة تشغيل', 'operational car': 'سيارة تشغيل', 'Rental car': 'سيارة إيجار', 'Rental car (fleet)': 'سيارة إيجار (الأسطول)',
  'Operational car (not for rent)': 'سيارة تشغيل (ليست للإيجار)', 'New car (operational, not in the list yet)': 'سيارة جديدة (تشغيل، ليست في القائمة)',
  'Type the make and model of the new car.': 'اكتب الشركة المصنعة والطراز للسيارة الجديدة.', 'This operational car is already in the list.': 'سيارة التشغيل هذه موجودة في القائمة.',
  'Pick it under Operational car.': 'اخترها من سيارة تشغيل.', 'Colour': 'اللون', 'Spent': 'المصروف',
  'Company cars that are not rented out, for example the Hyundai Kona or the KIA K8.': 'سيارات الشركة التي لا تؤجر، مثل هيونداي كونا أو كيا K8.',
  'Company cars that are not rented out. They never appear in the fleet, rentals or dashboards; pick them on an expense.': 'سيارات الشركة التي لا تؤجر. لا تظهر في الأسطول أو الإيجارات أو لوحات المعلومات؛ اخترها في المصروف.' });

let lang = 'en';
try { lang = localStorage.getItem('anamira.lang') || 'en'; } catch { /* storage blocked */ }
export const getLang = () => lang;
// v3.28 Rental history
Object.assign(AR, { 'Rental history': 'سجل الإيجارات', 'ERP rentals': 'إيجارات النظام', 'Before the ERP (old sheet)': 'قبل النظام (الجدول القديم)',
  'Before the ERP': 'قبل النظام', 'Old sheet': 'الجدول القديم', 'All customers': 'كل العملاء', 'Last month': 'الشهر الماضي', 'Today': 'اليوم',
  'Clear filters': 'مسح الفلاتر', 'Name, phone, plate, car or rental no.': 'الاسم، الهاتف، اللوحة، السيارة أو رقم العقد', 'Found': 'النتائج',
  'Every rental, from the ERP and from the old rental sheet. Search by name, car or dates.': 'كل الإيجارات من النظام ومن جدول الإيجارات القديم. ابحث بالاسم أو السيارة أو التاريخ.',
  'One date only shows who had a car on that day (handy for a fine). Two dates show every rental that touches the period.': 'تاريخ واحد يُظهر من كانت معه السيارة في ذلك اليوم (مفيد للمخالفات). تاريخان يُظهران كل إيجار ضمن الفترة.',
  'No rentals match. Clear a filter or try fewer words.': 'لا توجد إيجارات مطابقة. امسح فلتراً أو جرّب كلمات أقل.' });
export const t = (s) => (lang === 'ar' && AR[s]) || s;
export function setLang(l) {
  lang = l === 'ar' ? 'ar' : 'en';
  try { localStorage.setItem('anamira.lang', lang); } catch { /* ignore */ }
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
}
setLang(lang);
// v3.36: one expense shared by several rental cars
Object.assign(AR, { 'Add another car': 'إضافة سيارة أخرى', 'Split equally between': 'يقسم بالتساوي على', cars: 'سيارات', each: 'لكل سيارة',
  'each car gets its own expense': 'لكل سيارة مصروف خاص بها', 'shared by': 'مشترك بين', 'Pick the first rental car before adding more cars.': 'اختر سيارة الإيجار الأولى قبل إضافة سيارات أخرى.',
  'The same car is picked twice.': 'تم اختيار نفس السيارة مرتين.', records: 'سجلات', 'The next one was refused': 'تم رفض السجل التالي' });
// v3.38: view-only admins
Object.assign(AR, { 'View only': 'عرض فقط', 'Admin (view only)': 'مدير (عرض فقط)',
  'View only (sees everything an admin sees, cannot add, change or delete anything)': 'عرض فقط (يرى كل ما يراه المدير، ولا يمكنه الإضافة أو التعديل أو الحذف)',
  'Sees everything an admin sees, cannot add, change or delete anything': 'يرى كل ما يراه المدير، ولا يمكنه الإضافة أو التعديل أو الحذف',
  'View only: your account can look at everything but cannot add, change or delete anything.': 'عرض فقط: يمكن لحسابك رؤية كل شيء لكن لا يمكنه الإضافة أو التعديل أو الحذف.' });
// v3.40: who entered an expense and which account paid it
Object.assign(AR, { 'Paid from': 'دُفع من', 'Entered by': 'أدخله', 'Another user': 'مستخدم آخر' });
// v3.47: a new account typed in "Paid from" on an expense
Object.assign(AR, { 'Account in the list': 'حساب من القائمة', 'New account (type the name)': 'حساب جديد (اكتب الاسم)', 'Paid from account': 'حساب الدفع',
  'New account name': 'اسم الحساب الجديد', 'Account type': 'نوع الحساب', 'Bank account': 'حساب بنكي', "Owner's current account": 'الحساب الجاري للمالك', 'Cash or petty cash': 'نقد أو عهدة نقدية',
  "Cash, bank or an owner's current account (for example Current Account Okto). Leave empty to use the account set for the method.": 'نقد أو بنك أو الحساب الجاري للمالك (مثل Current Account Okto). اتركه فارغًا لاستخدام حساب طريقة الدفع.',
  'Type the name of the new account.': 'اكتب اسم الحساب الجديد.', 'An account with this name already exists': 'يوجد حساب بهذا الاسم بالفعل',
  'Pick it under Account in the list.': 'اختره من "حساب من القائمة".', 'Use another name, or change it in the chart of accounts.': 'استخدم اسمًا آخر أو عدّله في دليل الحسابات.',
  'No free account code: add the account in the chart of accounts.': 'لا يوجد رمز حساب متاح: أضف الحساب في دليل الحسابات.' });
// v3.42: charges of the car that are not linked to its agreement yet, asked before printing a contract
Object.assign(AR, { 'Salik or fines of this car in these dates are not linked to an agreement yet. Match all new fines to their rentals now, so they are charged and printed?': 'سالك أو مخالفات لهذه السيارة في هذه التواريخ غير مرتبطة بعقد بعد. هل تريد مطابقة كل المخالفات الجديدة مع إيجاراتها الآن لتُحمّل وتُطبع؟' });
// v3.43: an admin edits a posted voucher
Object.assign(AR, { 'This voucher keeps its number. If it is posted, the ledger is corrected when you save.': 'يحتفظ السند برقمه. وإذا كان مرحّلاً، يُصحَّح دفتر الأستاذ عند الحفظ.' });
// v3.44: supplier bills, payments and expenses in the ledger
Object.assign(AR, { 'All paid': 'مدفوع بالكامل', 'With sub-accounts': 'مع الحسابات الفرعية', 'Show them': 'إظهارها', 'Open vouchers': 'فتح السندات',
  'Dated after the "To" date, so not in this list': 'تاريخها بعد تاريخ "إلى"، لذلك لا تظهر في هذه القائمة',
  'There are entries before the "From" date.': 'توجد قيود قبل تاريخ "من".',
  'Not in the ledger yet, still a draft or waiting for approval': 'ليست في دفتر الأستاذ بعد، ما زالت مسودة أو بانتظار الموافقة',
  'This lists every line that names the supplier, also the cost side of a bill. For what is owed to them, open the': 'تعرض هذه القائمة كل سطر يذكر المورد، بما في ذلك جانب التكلفة في الفاتورة. لمعرفة المستحق له افتح' });
// v3.48: a supplier's own payable account
Object.assign(AR, { 'Payable account': 'حساب الذمم الدائنة',
  'Leave empty to use the usual supplier payables account. A change moves the bills and payments already entered too.': 'اتركه فارغًا لاستخدام حساب ذمم الموردين المعتاد. أي تغيير ينقل أيضًا الفواتير والدفعات المدخلة سابقًا.' });
