import {siteDay} from './src/lib/siteDay.ts';
export function normalizeVehicleNumber(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function createInitialDatabase(): PortalDatabase {
  const config: GateConfig = {
    siteCode: 'JTRWF',
    siteName: 'BALSONS JTRWF Internal Operations Facility',
    operationScheduleLabel: 'Fixed Daily Gate Operation (00:00 – 23:59)',
    gateLocations: ['Main Gate 01'],
    defaultGateLocation: 'Main Gate 01',
    overdueHoursThreshold: 12,
  };

  return {
    instanceId: crypto.randomUUID(),
    credentials: {},
    employees: [],
    challans: [],
    movements: [],
    conflicts: [],
    auditLogs: [],
    config,
    signOffs: [],
    processedLocalTx: {},
    sequenceCounter: 1,
    challanSequenceCounter: 1,
  };
}

export function nextMovementId(db: PortalDatabase, eventIso?: string): string {
  const dt = eventIso ? new Date(eventIso) : new Date();
  const stamp = (siteDay(dt) || siteDay())
    .replace(/-/g, '');
  const seq = String(db.sequenceCounter++).padStart(4, '0');
  return `MOV-JTRWF-${stamp}-${seq}`;
}

export function nextChallanNo(db: PortalDatabase): string {
  const year = new Date().getFullYear();
  const seq = String(db.challanSequenceCounter++).padStart(4, '0');
  return `CH-JTRWF-${year}-${seq}`;
}

export function nextAuditId(): string {
  return `AUD-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0,8).toUpperCase()}`;
}

export function nextConflictId(): string {
  return `CNF-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0,8).toUpperCase()}`;
}

export function appendAudit(
  db: PortalDatabase,
  actor: { email: string; name: string; role: UserRole },
  action: AuditRecord['action'],
  targetId: string,
  details: string,
  extra?: { deviceId?: string; gateLocation?: string }
): void {
  db.auditLogs.unshift({
    id: nextAuditId(),
    timestamp: new Date().toISOString(),
    actorEmail: actor.email,
    actorName: actor.name,
    actorRole: actor.role,
    action,
    targetId,
    details,
    deviceId: extra?.deviceId,
    gateLocation: extra?.gateLocation,
  });
  if (db.auditLogs.length > 1000) {
    db.auditLogs = db.auditLogs.slice(0, 1000);
  }
}

export function refreshOverdueStatuses(db: PortalDatabase): void {
  const now = Date.now();
  const thresholdMs = (db.config.overdueHoursThreshold || 12) * 3600 * 1000;
  const todayDate = siteDay();

  for (const mov of db.movements) {
    if (mov.status === 'OPEN') {
      if (mov.category === 'TOOL_EQUIPMENT' && mov.expectedReturnDate) {
        if (mov.expectedReturnDate < todayDate) {
          mov.status = 'OVERDUE';
          mov.warningStatus = 'OVERDUE_RETURN';
          mov.warningDetails = `Expected return date (${mov.expectedReturnDate}) exceeded.`;
        }
      } else {
        const entryMs = new Date(mov.entryTime).getTime();
        if (!Number.isNaN(entryMs) && now - entryMs > thresholdMs) {
          mov.status = 'OVERDUE';
        }
      }
    }
  }
}
function validatePhotoSize(dataUrl?: unknown): string | undefined {
  if (typeof dataUrl !== 'string' || !dataUrl.trim()) return undefined;
  const trimmed = dataUrl.trim();
  const allowedPrefix = /^data:(image\/(jpeg|jpg|png|webp|gif)|application\/pdf);base64,/i;
  if (!allowedPrefix.test(trimmed)) {
    throw new Error('Evidence must be a valid JPG, PNG, WebP image or PDF document.');
  }
  if (trimmed.length > 750_000) {
    throw new Error('Evidence file exceeds 500 KB compressed limit.');
  }
  return trimmed;
}

function processEmployeeEntry(
  db: PortalDatabase,
  actor: { email: string; name: string; role: UserRole },
  input: {
    employeeCode: string;
    gateLocation: string;
    remarks?: string;
    evidencePhotoDataUrl?: string;
    deviceId: string;
    eventTime?: string;
    localTxId?: string;
  }
): { ok: true; movement: GateMovement } | { ok: false; code: string; error: string } {
  const code = String(input.employeeCode || '').trim().toUpperCase();
  const emp = db.employees.find((e) => e.employeeCode.toUpperCase() === code);
  if (!emp) {
    return { ok: false, code: 'EMPLOYEE_NOT_FOUND', error: `Employee ${code} not found in JTRWF clearance directory.` };
  }

  const existingOpen = db.movements.find(
    (m) =>
      m.category === 'EMPLOYEE' &&
      m.employeeCode?.toUpperCase() === emp.employeeCode.toUpperCase() &&
      (m.status === 'OPEN' || m.status === 'OVERDUE')
  );
  if (existingOpen) {
    return {
      ok: false,
      code: 'DUPLICATE_OPEN_ENTRY',
      error: `Duplicate entry prevented: ${emp.name} (${emp.employeeCode}) already has an open entry (${existingOpen.id}).`,
    };
  }

  const indExpired = emp.inductionStatus === 'EXPIRED' || emp.inductionExpiryDate < siteDay(input.eventTime);
  const credExpired = emp.credentialStatus === 'EXPIRED' || emp.credentialExpiryDate < siteDay(input.eventTime);
  let warningStatus: GateMovement['warningStatus'] = 'NONE';
  let warningDetails: string | undefined;
  if (indExpired && credExpired) {
    warningStatus = 'EXPIRED_BOTH';
    warningDetails = `Expired induction (${emp.inductionExpiryDate}) and expired safety credential (${emp.credentialExpiryDate}). Entry allowed with warning.`;
  } else if (indExpired) {
    warningStatus = 'EXPIRED_INDUCTION';
    warningDetails = `Expired induction (${emp.inductionExpiryDate}). Entry allowed with warning.`;
  } else if (credExpired) {
    warningStatus = 'EXPIRED_CREDENTIAL';
    warningDetails = `Expired credential (${emp.credentialExpiryDate}). Entry allowed with warning.`;
  }

  const eventIso = input.eventTime || new Date().toISOString();
  const movement: GateMovement = {
    id: nextMovementId(db, eventIso),
    localTxId: input.localTxId,
    category: 'EMPLOYEE',
    direction: 'INWARD',
    status: 'OPEN',
    gateLocation: input.gateLocation || db.config.defaultGateLocation,
    operationMode: 'FIXED_DAILY',
    entryTime: eventIso,
    employeeCode: emp.employeeCode,
    employeeName: emp.name,
    department: emp.department,
    designation: emp.designation,
    inductionStatus: emp.inductionStatus,
    credentialStatus: emp.credentialStatus,
    warningStatus,
    warningDetails,
    remarks: input.remarks?.trim() || undefined,
    evidencePhotoDataUrl: input.evidencePhotoDataUrl,
    operatorEmail: actor.email,
    operatorName: actor.name,
    operatorRole: actor.role,
    deviceId: input.deviceId || 'GATE-WEB',
    syncStatus: 'SYNCED',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    updatedBy: actor.name,
  };

  db.movements.unshift(movement);
  appendAudit(
    db,
    actor,
    warningStatus === 'NONE' ? 'CREATE_MOVEMENT' : 'WARNING_LOGGED',
    movement.id,
    warningStatus === 'NONE'
      ? `Employee entry recorded for ${emp.name} (${emp.employeeCode}).`
      : `Employee entry recorded for ${emp.name} (${emp.employeeCode}) with warning: ${warningDetails}`,
    { deviceId: movement.deviceId, gateLocation: movement.gateLocation }
  );

  return { ok: true, movement };
}

function processEmployeeExit(
  db: PortalDatabase,
  actor: { email: string; name: string; role: UserRole },
  input: {
    movementId?: string;
    employeeCode?: string;
    gateLocation: string;
    exitRemarks?: string;
    exitEvidencePhotoDataUrl?: string;
    deviceId: string;
    eventTime?: string;
  }
): { ok: true; movement: GateMovement } | { ok: false; code: string; error: string } {
  let target: GateMovement | undefined;
  if (input.movementId) {
    target = db.movements.find((m) => m.id === input.movementId && m.category === 'EMPLOYEE');
  } else if (input.employeeCode) {
    const code = input.employeeCode.trim().toUpperCase();
    target = db.movements.find(
      (m) =>
        m.category === 'EMPLOYEE' &&
        m.employeeCode?.toUpperCase() === code &&
        (m.status === 'OPEN' || m.status === 'OVERDUE')
    );
  }

  if (!target) {
    return { ok: false, code: 'OPEN_ENTRY_NOT_FOUND', error: 'No open employee entry found to record exit.' };
  }
  if (target.status === 'CLOSED' || target.status === 'EXIT_RECORDED' || target.status === 'CANCELLED') {
    return {
      ok: false,
      code: 'DUPLICATE_EXIT_BLOCKED',
      error: `Duplicate exit prevented: Movement ${target.id} is already ${target.status}.`,
    };
  }

  const exitIso = input.eventTime || new Date().toISOString();
  target.status = 'CLOSED';
  target.exitTime = exitIso;
  target.exitRemarks = input.exitRemarks?.trim() || undefined;
  if (input.exitEvidencePhotoDataUrl) {
    target.exitEvidencePhotoDataUrl = input.exitEvidencePhotoDataUrl;
  }
  target.updatedAt = new Date().toISOString();
  target.updatedBy = actor.name;

  appendAudit(
    db,
    actor,
    'RECORD_EXIT',
    target.id,
    `Employee exit recorded for ${target.employeeName} (${target.employeeCode}) at ${input.gateLocation || target.gateLocation}.`,
    { deviceId: input.deviceId, gateLocation: input.gateLocation || target.gateLocation }
  );

  return { ok: true, movement: target };
}

function processVehicleEntry(
  db: PortalDatabase,
  actor: { email: string; name: string; role: UserRole },
  input: {
    vehicleNumber: string;
    vehicleType: string;
    driverName: string;
    driverMobile: string;
    helperName?: string;
    transporter: string;
    purpose: string;
    linkedPassRef?: string;
    gateLocation: string;
    remarks?: string;
    evidencePhotoDataUrl?: string;
    deviceId: string;
    eventTime?: string;
    localTxId?: string;
  }
): { ok: true; movement: GateMovement } | { ok: false; code: string; error: string } {
  if (![input.driverName, input.driverMobile, input.transporter, input.vehicleType, input.purpose].every(x => x?.trim())) {
    return {ok:false, code:'MISSING_DETAILS', error:'Complete all required vehicle and driver details.'};
  }
  const norm = normalizeVehicleNumber(input.vehicleNumber || '');
  if (norm.length < 4) {
    return { ok: false, code: 'INVALID_VEHICLE', error: 'Enter a valid vehicle registration number.' };
  }

  const duplicate = db.movements.find(
    (m) =>
      m.category === 'VEHICLE' &&
      m.normalizedVehicleNumber === norm &&
      (m.status === 'OPEN' || m.status === 'OVERDUE')
  );
  if (duplicate) {
    return {
      ok: false,
      code: 'DUPLICATE_OPEN_VEHICLE',
      error: `Duplicate vehicle entry prevented: ${input.vehicleNumber.toUpperCase()} already has an open entry (${duplicate.id}).`,
    };
  }

  const eventIso = input.eventTime || new Date().toISOString();
  const movement: GateMovement = {
    id: nextMovementId(db, eventIso),
    localTxId: input.localTxId,
    category: 'VEHICLE',
    direction: 'INWARD',
    status: 'OPEN',
    gateLocation: input.gateLocation || db.config.defaultGateLocation,
    operationMode: 'FIXED_DAILY',
    entryTime: eventIso,
    vehicleNumber: input.vehicleNumber.trim().toUpperCase(),
    normalizedVehicleNumber: norm,
    vehicleType: input.vehicleType.trim(),
    driverName: input.driverName.trim(),
    driverMobile: input.driverMobile.trim(),
    helperName: input.helperName?.trim() || undefined,
    transporter: input.transporter.trim(),
    purpose: input.purpose.trim(),
    linkedPassRef: input.linkedPassRef?.trim() || undefined,
    warningStatus: 'NONE',
    remarks: input.remarks?.trim() || undefined,
    evidencePhotoDataUrl: input.evidencePhotoDataUrl,
    operatorEmail: actor.email,
    operatorName: actor.name,
    operatorRole: actor.role,
    deviceId: input.deviceId || 'GATE-WEB',
    syncStatus: 'SYNCED',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    updatedBy: actor.name,
  };

  db.movements.unshift(movement);
  appendAudit(
    db,
    actor,
    'CREATE_MOVEMENT',
    movement.id,
    `Vehicle entry recorded for ${movement.vehicleNumber} (${movement.vehicleType}), Driver: ${movement.driverName}.`,
    { deviceId: movement.deviceId, gateLocation: movement.gateLocation }
  );

  return { ok: true, movement };
}

function processVehicleExit(
  db: PortalDatabase,
  actor: { email: string; name: string; role: UserRole },
  input: {
    movementId: string;
    gateLocation: string;
    exitRemarks?: string;
    exitEvidencePhotoDataUrl?: string;
    deviceId: string;
    eventTime?: string;
  }
): { ok: true; movement: GateMovement } | { ok: false; code: string; error: string } {
  const target = db.movements.find((m) => m.id === input.movementId && m.category === 'VEHICLE');
  if (!target) {
    return {
      ok: false,
      code: 'VEHICLE_ENTRY_REQUIRED',
      error: 'Vehicle exit must link to an existing open vehicle entry.',
    };
  }
  if (target.status === 'CLOSED' || target.status === 'EXIT_RECORDED' || target.status === 'CANCELLED') {
    return {
      ok: false,
      code: 'DUPLICATE_VEHICLE_EXIT',
      error: `Duplicate exit prevented: Vehicle movement ${target.id} is already ${target.status}.`,
    };
  }

  const exitIso = input.eventTime || new Date().toISOString();
  target.status = 'CLOSED';
  target.exitTime = exitIso;
  target.exitRemarks = input.exitRemarks?.trim() || undefined;
  if (input.exitEvidencePhotoDataUrl) {
    target.exitEvidencePhotoDataUrl = input.exitEvidencePhotoDataUrl;
  }
  target.updatedAt = new Date().toISOString();
  target.updatedBy = actor.name;

  appendAudit(
    db,
    actor,
    'RECORD_EXIT',
    target.id,
    `Vehicle exit recorded for ${target.vehicleNumber} linked to open entry ${target.id}.`,
    { deviceId: input.deviceId, gateLocation: input.gateLocation || target.gateLocation }
  );

  return { ok: true, movement: target };
}

function processChallanExit(
  db: PortalDatabase,
  actor: { email: string; name: string; role: UserRole },
  input: {
    challanNo: string;
    gateLocation: string;
    checkedQuantities: { equipmentId: string; checkedQty: number }[];
    driverAcknowledgement?: string;
    remarks?: string;
    evidencePhotoDataUrl?: string;
    deviceId: string;
    eventTime?: string;
    localTxId?: string;
  }
): { ok: true; movement: GateMovement; challan: AssetChallan } | { ok: false; code: string; error: string } {
  const challan = db.challans.find(
    (c) => c.challanNo.toUpperCase() === String(input.challanNo || '').trim().toUpperCase()
  );
  if (!challan) {
    return { ok: false, code: 'CHALLAN_NOT_FOUND', error: `Challan ${input.challanNo} not found.` };
  }
  if (challan.status !== 'APPROVED') {
    appendAudit(
      db,
      actor,
      'EXCEPTION_BLOCKED',
      challan.challanNo,
      `Blocked Gate exit attempt on challan ${challan.challanNo} with status ${challan.status}.`,
      { deviceId: input.deviceId, gateLocation: input.gateLocation }
    );
    return {
      ok: false,
      code: 'CHALLAN_NOT_APPROVED',
      error: `Exit rejected: Challan ${challan.challanNo} status is ${challan.status}. Approved challan required.`,
    };
  }

  for (const item of challan.items) {
    const match = (input.checkedQuantities || []).find((q) => q.equipmentId === item.equipmentId);
    if (!match || Number(match.checkedQty) !== Number(item.qty)) {
      appendAudit(
        db,
        actor,
        'EXCEPTION_BLOCKED',
        challan.challanNo,
        `Blocked Gate exit on ${challan.challanNo}: quantity mismatch for ${item.equipmentId} (expected ${item.qty}, checked ${match?.checkedQty ?? 'missing'}).`,
        { deviceId: input.deviceId, gateLocation: input.gateLocation }
      );
      return {
        ok: false,
        code: 'QUANTITY_MISMATCH',
        error: `Exit rejected: Verified quantity for ${item.equipmentId} (${match?.checkedQty ?? 0}) does not match approved quantity (${item.qty}). Gate cannot alter approved IDs or quantities.`,
      };
    }
  }

  const eventIso = input.eventTime || new Date().toISOString();
  const movementId = nextMovementId(db, eventIso);
  const summary = challan.items.map((i) => `${i.equipmentId} (${i.qty} ${i.unit})`).join(', ');
  const isReturnable = challan.movementClass === 'RETURNABLE';

  const movement: GateMovement = {
    id: movementId,
    localTxId: input.localTxId,
    category: 'TOOL_EQUIPMENT',
    direction: 'OUTWARD',
    status: isReturnable ? 'OPEN' : 'CLOSED',
    gateLocation: input.gateLocation || challan.gateLocation || db.config.defaultGateLocation,
    operationMode: 'FIXED_DAILY',
    entryTime: eventIso,
    exitTime: isReturnable ? undefined : eventIso,
    expectedReturnDate: challan.expectedReturnDate,
    challanNo: challan.challanNo,
    equipmentSummary: summary,
    checkedQuantities: input.checkedQuantities,
    vehicleNumber: challan.vehicleNumber,
    normalizedVehicleNumber: normalizeVehicleNumber(challan.vehicleNumber || ''),
    driverName: challan.driverName,
    purpose: challan.purpose,
    warningStatus: 'NONE',
    remarks: input.remarks?.trim() || `Verified against approved challan ${challan.challanNo}`,
    evidencePhotoDataUrl: input.evidencePhotoDataUrl,
    operatorEmail: actor.email,
    operatorName: actor.name,
    operatorRole: actor.role,
    deviceId: input.deviceId || 'GATE-WEB',
    syncStatus: 'SYNCED',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    updatedBy: actor.name,
  };

  challan.status = isReturnable ? 'USED' : 'CLOSED';
  challan.gateMovementId = movementId;
  challan.gateLocation = movement.gateLocation;
  challan.gateVerifiedBy = actor.name;
  challan.gateVerifiedAt = eventIso;
  challan.actualExitDateTime = eventIso;
  challan.driverAcknowledgement = input.driverAcknowledgement?.trim() || challan.driverName;
  challan.driverAckAt = eventIso;
  challan.gateClosureStatus = isReturnable ? 'OPEN' : 'NON_RETURNABLE_CLOSED';
  if (!isReturnable) {
    challan.closedBy = actor.name;
    challan.closedDateTime = eventIso;
    challan.closureRemarks = 'Non-returnable outward movement verified & closed at Gate.';
  }
  for (const item of challan.items) {
    item.quantityChecked = item.qty;
  }

  db.movements.unshift(movement);
  appendAudit(
    db,
    actor,
    'CHALLAN_VERIFIED_EXIT',
    challan.challanNo,
    `Verified outward tool/equipment exit for ${challan.challanNo} (${summary}) under Gate Movement ${movementId}.`,
    { deviceId: movement.deviceId, gateLocation: movement.gateLocation }
  );

  return { ok: true, movement, challan };
}

function processChallanReturn(
  db: PortalDatabase,
  actor: { email: string; name: string; role: UserRole },
  input: {
    challanNo: string;
    securityInDate: string;
    conditionAtReturn: string;
    receivingPerson: string;
    closureRemarks?: string;
    gateLocation: string;
    exitEvidencePhotoDataUrl?: string;
    deviceId: string;
    eventTime?: string;
  }
): { ok: true; challan: AssetChallan; movement?: GateMovement } | { ok: false; code: string; error: string } {
  const challan = db.challans.find(
    (c) => c.challanNo.toUpperCase() === String(input.challanNo || '').trim().toUpperCase()
  );
  if (!challan) {
    return { ok: false, code: 'CHALLAN_NOT_FOUND', error: `Challan ${input.challanNo} not found.` };
  }
  if (challan.status === 'CLOSED' || challan.status === 'CANCELLED') {
    return { ok: false, code: 'CHALLAN_ALREADY_CLOSED', error: `Challan ${challan.challanNo} is already ${challan.status}.` };
  }
  if (challan.status !== 'USED') {
    return { ok: false, code: 'CHALLAN_NOT_OUT', error: `Challan ${challan.challanNo} has not exited yet (status: ${challan.status}).` };
  }

  const returnIso = input.eventTime || new Date().toISOString();
  const returnRef = `RET-${challan.challanNo}`;
  challan.status = 'CLOSED';
  challan.securityInDate = input.securityInDate || siteDay(returnIso);
  challan.actualReturnDateTime = returnIso;
  challan.returnChallanReference = returnRef;
  challan.gateClosureStatus = 'RETURNED_CLOSED';
  challan.conditionAtReturn = input.conditionAtReturn.trim() || 'Good';
  challan.receivingPerson = input.receivingPerson.trim() || challan.responsibleBalsonsPerson;
  challan.receivingAckAt = returnIso;
  challan.closureRemarks = input.closureRemarks?.trim() || 'All returnable items verified and closed at Gate.';
  challan.closedBy = actor.name;
  challan.closedDateTime = returnIso;

  const movement = db.movements.find((m) => m.challanNo === challan.challanNo && m.category === 'TOOL_EQUIPMENT');
  if (movement) {
    movement.status = 'CLOSED';
    movement.exitTime = returnIso;
    movement.exitRemarks = `Return closure recorded (${challan.conditionAtReturn}). ${challan.closureRemarks}`;
    if (input.exitEvidencePhotoDataUrl) {
      movement.exitEvidencePhotoDataUrl = input.exitEvidencePhotoDataUrl;
    }
    movement.updatedAt = new Date().toISOString();
    movement.updatedBy = actor.name;
  }

  appendAudit(
    db,
    actor,
    'CHALLAN_RETURN_CLOSED',
    challan.challanNo,
    `Return closure completed for ${challan.challanNo} (Security In Date: ${challan.securityInDate}, Condition: ${challan.conditionAtReturn}).`,
    { deviceId: input.deviceId, gateLocation: input.gateLocation || challan.gateLocation }
  );

  return { ok: true, challan, movement };
}

const enc=new TextEncoder()
function hex(b){return [...new Uint8Array(b)].map(n=>n.toString(16).padStart(2,'0')).join('')}
async function digest(v){return hex(await crypto.subtle.digest('SHA-256',enc.encode(v)))}
async function hashPassword(pass,salt=crypto.randomUUID()){
 const key=await crypto.subtle.importKey('raw',enc.encode(pass),'PBKDF2',false,['deriveBits'])
 return salt+':'+hex(await crypto.subtle.deriveBits({name:'PBKDF2',salt:enc.encode(salt),iterations:100000,hash:'SHA-256'},key,256))
}
async function verifyPasswordHash(pass,stored){
 const actual=await hashPassword(pass,stored.split(':')[0])
 let diff=actual.length^stored.length
 for(let i=0;i<actual.length;i++)diff|=actual.charCodeAt(i)^stored.charCodeAt(i)
 return !diff
}
const getEnvPasscode=()=>'', isPortalInitialized=db=>Boolean(db.credentials.adminHash&&db.credentials.supervisorHash)
export function router(state){
 let dirty=false
 const routes=[]
 const loadDatabase=()=>state.db, saveDatabase=()=>{dirty=true}
 const loginAttempts=new Map(state.attempts)
 const signToken=async user=>{
   const token=crypto.randomUUID()+crypto.randomUUID()
   state.sessions=state.sessions.filter(x=>x.exp>Date.now()).slice(-49)
   state.sessions.push({hash:await digest(token),user,exp:Date.now()+28800000})
   dirty=true;return token
 }
 const requireAuth=async(req,res,next)=>{
   const hash=await digest((req.headers.authorization||'').replace(/^Bearer /,''))
   const session=state.sessions.find(x=>x.exp>Date.now()&&x.hash===hash)
   if(!session)return res.status(401).json({error:'Please sign in again.'})
   req.user=session.user;return next()
 }
 const requireAdmin=(req,res,next)=>req.user.role==='ADMIN'?next():res.status(403).json({error:'Admin required.'})
 const app=Object.fromEntries(['get','post','patch'].map(m=>[m,(path,...handlers)=>routes.push({m,path,handlers})]))
  app.get('/api/instance', (_req,res)=>{res.json({id:loadDatabase().instanceId})});
  app.get('/api/health', (_req, res) => {
    res.json({ app: 'BALSONS-GATE-06', ok: true, time: new Date().toISOString() });
  });

  app.get('/api/ping', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({ ok: true, ts: Date.now() });
  });

  app.get('/api/auth/status', (_req, res) => {
    const db = loadDatabase();
    res.json({
      initialized: isPortalInitialized(db),
      hasEnvPasscodes: Boolean(getEnvPasscode('ADMIN') && getEnvPasscode('GATE_SUPERVISOR')),
    });
  });

  app.post('/api/auth/bootstrap', async (req, res) => {
    const db = loadDatabase();
    if (isPortalInitialized(db)) {
      res.status(409).json({ error: 'Portal credentials have already been initialized.' });
      return;
    }
    const adminPasscode = String(req.body?.adminPasscode || '');
    const supervisorPasscode = String(req.body?.supervisorPasscode || '');
    const adminName = String(req.body?.adminName || 'BALSONS Portal Admin').trim();
    const supervisorName = String(req.body?.supervisorName || 'JTRWF Gate Supervisor').trim();

    if (adminPasscode.length < 6 || supervisorPasscode.length < 6) {
      res.status(400).json({ error: 'Passcodes must be at least 6 characters long.' });
      return;
    }

    if (!adminName || !supervisorName || adminPasscode === supervisorPasscode || adminPasscode.trim().length < 6 || supervisorPasscode.trim().length < 6) {
      res.status(400).json({error: 'Enter both names and two different passcodes of at least six non-space characters.'});
      return;
    }
    db.credentials.adminHash = await hashPassword(adminPasscode);
    db.credentials.supervisorHash = await hashPassword(supervisorPasscode);
    db.credentials.adminName = adminName;
    db.credentials.supervisorName = supervisorName;
    saveDatabase(db);

    const user: AuthUser = {
      id: 'USR-ADMIN-01',
      name: adminName,
      email: 'admin@balsons-jtrwf.local',
      role: 'ADMIN',
    };
    const token = await signToken(user);
    res.json({ token, user });
  });

  app.post('/api/auth/login', async (req, res) => {
    const role = req.body?.role as UserRole;
    const passcode = String(req.body?.passcode || '');
    const operatorName = String(req.body?.operatorName || '').trim();
    if (role !== 'ADMIN' && role !== 'GATE_SUPERVISOR') {
      res.status(400).json({ error: 'Role must be ADMIN or GATE_SUPERVISOR.' });
      return;
    }

    const clientKey = role;
    const attempt = loginAttempts.get(clientKey);
    if (attempt && attempt.lockedUntil > Date.now()) {
      const waitSec = Math.ceil((attempt.lockedUntil - Date.now()) / 1000);
      res.status(429).json({ error: `Too many failed attempts. Try again in ${waitSec}s.` });
      return;
    }

    const db = loadDatabase();
    if (!isPortalInitialized(db)) {
      res.status(412).json({ error: 'Portal credentials are not initialized yet.' });
      return;
    }

    const envPass = getEnvPasscode(role);
    const storedHash = role === 'ADMIN' ? db.credentials.adminHash : db.credentials.supervisorHash;
    let valid = false;

    if (envPass) {
      valid = false;
    } else if (storedHash) {
      valid = await verifyPasswordHash(passcode, storedHash);
    }

    if (!valid) {
      const nextCount = (attempt?.count || 0) + 1;
      loginAttempts.set(clientKey, {
        count: nextCount,
        lockedUntil: nextCount >= 5 ? Date.now() + 900_000 : 0,
      });
      res.status(401).json({ error: 'Invalid passcode for selected role.' });
      return;
    }

    loginAttempts.delete(clientKey);
    const defaultName =
      role === 'ADMIN'
        ? db.credentials.adminName || 'BALSONS Portal Admin'
        : db.credentials.supervisorName || 'JTRWF Gate Supervisor';

    const user: AuthUser = {
      id: role === 'ADMIN' ? 'USR-ADMIN-01' : 'USR-SUP-01',
      name: operatorName || defaultName,
      email: role === 'ADMIN' ? 'admin@balsons-jtrwf.local' : 'supervisor@balsons-jtrwf.local',
      role,
    };

    const token = await signToken(user);
    res.json({ token, user });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  app.get('/api/portal/state', requireAuth, (_req: AuthenticatedRequest, res) => {
    const db = loadDatabase();
    refreshOverdueStatuses(db);
    res.json({
      employees: db.employees,
      challans: db.challans,
      movements: db.movements,
      conflicts: db.conflicts,
      auditLogs: db.auditLogs,
      config: db.config,
      signOffs: db.signOffs,
      serverTime: new Date().toISOString(),
    });
  });

  app.post('/api/movements/employee/entry', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const db = loadDatabase();
      const photo = validatePhotoSize(req.body?.evidencePhotoDataUrl);
      const result = processEmployeeEntry(db, req.user!, {
        employeeCode: String(req.body?.employeeCode || ''),
        gateLocation: String(req.body?.gateLocation || db.config.defaultGateLocation),
        remarks: req.body?.remarks ? String(req.body.remarks) : undefined,
        evidencePhotoDataUrl: photo,
        deviceId: String(req.body?.deviceId || 'GATE-WEB'),
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error, code: result.code });
        return;
      }
      saveDatabase(db);
      res.json({ movement: result.movement });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to record employee entry.' });
    }
  });

  app.post('/api/movements/employee/exit', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const db = loadDatabase();
      const photo = validatePhotoSize(req.body?.exitEvidencePhotoDataUrl);
      const result = processEmployeeExit(db, req.user!, {
        movementId: req.body?.movementId ? String(req.body.movementId) : undefined,
        employeeCode: req.body?.employeeCode ? String(req.body.employeeCode) : undefined,
        gateLocation: String(req.body?.gateLocation || db.config.defaultGateLocation),
        exitRemarks: req.body?.exitRemarks ? String(req.body.exitRemarks) : undefined,
        exitEvidencePhotoDataUrl: photo,
        deviceId: String(req.body?.deviceId || 'GATE-WEB'),
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error, code: result.code });
        return;
      }
      saveDatabase(db);
      res.json({ movement: result.movement });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to record employee exit.' });
    }
  });

  app.post('/api/movements/vehicle/entry', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const db = loadDatabase();
      const photo = validatePhotoSize(req.body?.evidencePhotoDataUrl);
      const { vehicleNumber, vehicleType, driverName, driverMobile, transporter, purpose } = req.body || {};
      if (!vehicleNumber || !vehicleType || !driverName || !driverMobile || !transporter || !purpose) {
        res.status(400).json({ error: 'Vehicle number, type, driver name, mobile, transporter, and purpose are required.' });
        return;
      }
      const result = processVehicleEntry(db, req.user!, {
        vehicleNumber: String(vehicleNumber),
        vehicleType: String(vehicleType),
        driverName: String(driverName),
        driverMobile: String(driverMobile),
        helperName: req.body?.helperName ? String(req.body.helperName) : undefined,
        transporter: String(transporter),
        purpose: String(purpose),
        linkedPassRef: req.body?.linkedPassRef ? String(req.body.linkedPassRef) : undefined,
        gateLocation: String(req.body?.gateLocation || db.config.defaultGateLocation),
        remarks: req.body?.remarks ? String(req.body.remarks) : undefined,
        evidencePhotoDataUrl: photo,
        deviceId: String(req.body?.deviceId || 'GATE-WEB'),
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error, code: result.code });
        return;
      }
      saveDatabase(db);
      res.json({ movement: result.movement });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to record vehicle entry.' });
    }
  });

  app.post('/api/movements/vehicle/exit', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const db = loadDatabase();
      const photo = validatePhotoSize(req.body?.exitEvidencePhotoDataUrl);
      const result = processVehicleExit(db, req.user!, {
        movementId: String(req.body?.movementId || ''),
        gateLocation: String(req.body?.gateLocation || db.config.defaultGateLocation),
        exitRemarks: req.body?.exitRemarks ? String(req.body.exitRemarks) : undefined,
        exitEvidencePhotoDataUrl: photo,
        deviceId: String(req.body?.deviceId || 'GATE-WEB'),
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error, code: result.code });
        return;
      }
      saveDatabase(db);
      res.json({ movement: result.movement });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to record vehicle exit.' });
    }
  });

  app.post('/api/movements/challan/exit', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const db = loadDatabase();
      const photo = validatePhotoSize(req.body?.evidencePhotoDataUrl);
      const result = processChallanExit(db, req.user!, {
        challanNo: String(req.body?.challanNo || ''),
        gateLocation: String(req.body?.gateLocation || db.config.defaultGateLocation),
        checkedQuantities: Array.isArray(req.body?.checkedQuantities) ? req.body.checkedQuantities : [],
        driverAcknowledgement: req.body?.driverAcknowledgement ? String(req.body.driverAcknowledgement) : undefined,
        remarks: req.body?.remarks ? String(req.body.remarks) : undefined,
        evidencePhotoDataUrl: photo,
        deviceId: String(req.body?.deviceId || 'GATE-WEB'),
      });
      if (!result.ok) {
        saveDatabase(db);
        res.status(400).json({ error: result.error, code: result.code });
        return;
      }
      saveDatabase(db);
      res.json({ movement: result.movement, challan: result.challan });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to verify challan exit.' });
    }
  });

  app.post('/api/movements/challan/return', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const db = loadDatabase();
      const photo = validatePhotoSize(req.body?.exitEvidencePhotoDataUrl);
      const result = processChallanReturn(db, req.user!, {
        challanNo: String(req.body?.challanNo || ''),
        securityInDate: String(req.body?.securityInDate || siteDay()),
        conditionAtReturn: String(req.body?.conditionAtReturn || 'Good'),
        receivingPerson: String(req.body?.receivingPerson || ''),
        closureRemarks: req.body?.closureRemarks ? String(req.body.closureRemarks) : undefined,
        gateLocation: String(req.body?.gateLocation || db.config.defaultGateLocation),
        exitEvidencePhotoDataUrl: photo,
        deviceId: String(req.body?.deviceId || 'GATE-WEB'),
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error, code: result.code });
        return;
      }
      saveDatabase(db);
      res.json({ challan: result.challan, movement: result.movement });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to record return closure.' });
    }
  });

  app.patch('/api/movements/:id/correct', requireAuth, (req: AuthenticatedRequest, res) => {
    const db = loadDatabase();
    const mov = db.movements.find((m) => m.id === req.params.id);
    if (!mov) {
      res.status(404).json({ error: 'Movement record not found.' });
      return;
    }
    const reason = String(req.body?.correctionReason || '').trim();
    if (reason.length < 5) {
      res.status(400).json({ error: 'A detailed correction reason (minimum 5 characters) is mandatory.' });
      return;
    }

    const beforeStatus = mov.status;
    const beforeGate = mov.gateLocation;
    const beforeRemarks = mov.remarks || '';

    if (req.body?.gateLocation) mov.gateLocation = String(req.body.gateLocation).trim();
    if (req.body?.remarks !== undefined) mov.remarks = String(req.body.remarks).trim();
    if (req.body?.exitRemarks !== undefined) mov.exitRemarks = String(req.body.exitRemarks).trim();
    if (req.body?.status === 'CLOSED' && (mov.status === 'OPEN' || mov.status === 'OVERDUE')) {
      mov.status = 'CLOSED';
      mov.exitTime = mov.exitTime || new Date().toISOString();
    }
    mov.correctionReason = reason;
    mov.updatedAt = new Date().toISOString();
    mov.updatedBy = req.user!.name;

    appendAudit(
      db,
      req.user!,
      'CORRECTION',
      mov.id,
      `Correction applied (${beforeStatus} -> ${mov.status}, Gate: ${beforeGate} -> ${mov.gateLocation}). Reason: ${reason}. Prev remarks: "${beforeRemarks}"`,
      { deviceId: String(req.body?.deviceId || mov.deviceId), gateLocation: mov.gateLocation }
    );
    saveDatabase(db);
    res.json({ movement: mov });
  });

  app.post('/api/challans', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const db = loadDatabase();
    const body = req.body || {};
    const itemsRaw = Array.isArray(body.items) ? body.items : [];
    if (itemsRaw.length === 0) {
      res.status(400).json({ error: 'At least one tool or equipment item is required.' });
      return;
    }
    const challanNo = nextChallanNo(db);
    const nowIso = new Date().toISOString();
    const approveNow = Boolean(body.approveImmediately);
    const movementClass = body.movementClass === 'NON_RETURNABLE' ? 'NON_RETURNABLE' : 'RETURNABLE';

    const challan: AssetChallan = {
      challanNo,
      challanDate: siteDay(nowIso),
      projectCode: 'JTRWF',
      movementType: 'OUTWARD',
      movementClass,
      gateLocation: String(body.gateLocation || db.config.defaultGateLocation),
      approvalReference: approveNow ? `APR-ADM-${Date.now().toString().slice(-6)}` : 'PENDING-APPROVAL',
      status: approveNow ? 'APPROVED' : 'DRAFT',
      assetFrom: String(
        body.assetFrom ||
          'BALSONS HEAVY LIFT AND SHIFT AT-MANJAR WADI, PO- RANJANI TAKL-JUNNER DIST-PUNE-410504'
      ).trim(),
      fromGstNo: String(body.fromGstNo || '27AOZPM9947H2ZS').trim(),
      assetTo: String(body.assetTo || '').trim(),
      toGstNo: String(body.toGstNo || '19AAACC5823E2ZV').trim(),
      challanNote: body.challanNote ? String(body.challanNote).trim() : undefined,
      responsibleTransporter: String(body.responsibleTransporter || 'BALSONS Internal Fleet').trim(),
      responsibleBalsonsPerson: String(body.responsibleBalsonsPerson || '').trim(),
      purpose: String(body.purpose || '').trim(),
      expectedReturnDate: movementClass === 'RETURNABLE' ? String(body.expectedReturnDate || '') : undefined,
      relatedStoresReference: String(body.relatedStoresReference || 'STR-MANUAL').trim(),
      vehicleNumber: String(body.vehicleNumber || '').trim().toUpperCase(),
      vehicleType: String(body.vehicleType || 'Utility Pickup').trim(),
      driverName: String(body.driverName || '').trim(),
      driverMobile: String(body.driverMobile || '').trim(),
      helperName: String(body.helperName || '—').trim(),
      externalMovementReference: String(body.externalMovementReference || '').trim(),
      items: itemsRaw.map((item: Record<string, unknown>, idx: number) => ({
        srNo: idx + 1,
        equipmentId: String(item.equipmentId || '').trim().toUpperCase(),
        description: String(item.description || '').trim(),
        brandModel: String(item.brandModel || '—').trim(),
        serialNumber: String(item.serialNumber || '—').trim(),
        sizeDimensions: item.sizeDimensions ? String(item.sizeDimensions).trim() : undefined,
        qty: Math.max(1, Number(item.qty) || 1),
        unit: String(item.unit || 'Nos').trim(),
        condition: String(item.condition || 'Good').trim(),
        returnable: movementClass === 'RETURNABLE',
        remarks: String(item.remarks || '').trim(),
      })),
      preparedBy: req.user!.name,
      preparedAt: nowIso,
      storesLead: approveNow ? `${req.user!.name} (Admin Approval)` : undefined,
      storesLeadAt: approveNow ? nowIso : undefined,
      authorisedSignatory: approveNow ? String(body.authorisedSignatory || 'PRASHANT') : undefined,
      printCount: 0,
    };

    if (!challan.assetTo || !challan.responsibleBalsonsPerson || !challan.purpose) {
      res.status(400).json({ error: 'Asset To, Responsible BALSONS Person, and Purpose are required.' });
      return;
    }

    db.challans.unshift(challan);
    appendAudit(
      db,
      req.user!,
      approveNow ? 'CHALLAN_APPROVED' : 'CHALLAN_CREATED',
      challan.challanNo,
      `Created challan ${challan.challanNo} (${challan.movementClass}, ${challan.items.length} item line(s))${approveNow ? ' with immediate approval' : ' as Draft'}.`,
      { gateLocation: challan.gateLocation }
    );
    saveDatabase(db);
    res.json({ challan });
  });

  app.post('/api/challans/:challanNo/approve', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const db = loadDatabase();
    const challan = db.challans.find((c) => c.challanNo === req.params.challanNo);
    if (!challan) {
      res.status(404).json({ error: 'Challan not found.' });
      return;
    }
    if (challan.status !== 'DRAFT') {
      res.status(400).json({ error: `Cannot approve challan in ${challan.status} status.` });
      return;
    }
    const nowIso = new Date().toISOString();
    challan.status = 'APPROVED';
    challan.approvalReference = String(req.body?.approvalReference || `APR-ADM-${Date.now().toString().slice(-6)}`);
    challan.storesLead = String(req.body?.storesLead || req.user!.name);
    challan.storesLeadAt = nowIso;
    challan.siteIncharge = challan.movementClass === 'NON_RETURNABLE' ? req.user!.name : challan.siteIncharge;
    challan.siteInchargeAt = challan.movementClass === 'NON_RETURNABLE' ? nowIso : challan.siteInchargeAt;
    challan.authorisedSignatory = 'BALSONS JTRWF Authorised Signatory';

    appendAudit(
      db,
      req.user!,
      'CHALLAN_APPROVED',
      challan.challanNo,
      `Approved challan ${challan.challanNo} (${challan.approvalReference}).`,
      { gateLocation: challan.gateLocation }
    );
    saveDatabase(db);
    res.json({ challan });
  });

  app.post('/api/challans/:challanNo/cancel', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const db = loadDatabase();
    const challan = db.challans.find((c) => c.challanNo === req.params.challanNo);
    if (!challan) {
      res.status(404).json({ error: 'Challan not found.' });
      return;
    }
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 5) {
      res.status(400).json({ error: 'Cancellation reason (min 5 characters) is required.' });
      return;
    }
    if (challan.status === 'USED' || challan.status === 'CLOSED') {
      res.status(400).json({ error: `Cannot cancel challan already ${challan.status}.` });
      return;
    }
    challan.status = 'CANCELLED';
    challan.gateClosureStatus = 'CANCELLED';
    challan.cancellationReason = reason;
    appendAudit(
      db,
      req.user!,
      'CHALLAN_CANCELLED',
      challan.challanNo,
      `Cancelled challan ${challan.challanNo}. Reason: ${reason}`,
      { gateLocation: challan.gateLocation }
    );
    saveDatabase(db);
    res.json({ challan });
  });

  app.post('/api/challans/:challanNo/print', requireAuth, (req: AuthenticatedRequest, res) => {
    const db = loadDatabase();
    const challan = db.challans.find((c) => c.challanNo === req.params.challanNo);
    if (!challan) {
      res.status(404).json({ error: 'Challan not found.' });
      return;
    }
    if (challan.status === 'DRAFT' || challan.status === 'CANCELLED') {
      res.status(400).json({ error: `Unapproved or cancelled challan (${challan.status}) cannot be printed as an approved Gate pass.` });
      return;
    }
    challan.printCount += 1;
    appendAudit(
      db,
      req.user!,
      'CHALLAN_PRINTED',
      challan.challanNo,
      `Printed/previewed A4 challan ${challan.challanNo} (print count: ${challan.printCount}).`,
      { gateLocation: challan.gateLocation }
    );
    saveDatabase(db);
    res.json({ challan });
  });

  app.post('/api/sync', requireAuth, (req: AuthenticatedRequest, res) => {
    const db = loadDatabase();
    const txs = Array.isArray(req.body?.transactions) ? (req.body.transactions as OfflineTransaction[]) : [];
    const results: {
      local_tx_id: string;
      sync_status: 'SYNCED' | 'CONFLICT_REVIEW' | 'FAILED';
      movementId?: string;
      conflictId?: string;
      error?: string;
    }[] = [];

    for (const tx of txs) {
      if (!tx || !tx.local_tx_id) continue;

      const existing = db.processedLocalTx[tx.local_tx_id];
      if (existing) {
        results.push({
          local_tx_id: tx.local_tx_id,
          sync_status: existing.syncStatus,
          movementId: existing.movementId,
          conflictId: existing.conflictId,
        });
        continue;
      }

      const actor = {
        email: req.user!.email,
        name: tx.operator_name || req.user!.name,
        role: req.user!.role,
      };
      const payload = {...(tx.payload || {})};
      if (typeof payload.movementId === 'string') {
        const linked = db.processedLocalTx[payload.movementId];
        if (linked?.movementId) payload.movementId = linked.movementId;
      }

      let outcome: { ok: boolean; movementId?: string; error?: string } = { ok: false, error: 'Unsupported offline movement type.' };

      if (tx.movement_type === 'EMPLOYEE_ENTRY') {
        const r = processEmployeeEntry(db, actor, {
          employeeCode: String(payload.employeeCode || ''),
          gateLocation: String(payload.gateLocation || db.config.defaultGateLocation),
          remarks: payload.remarks ? String(payload.remarks) : undefined,
          evidencePhotoDataUrl: validatePhotoSize(payload.evidencePhotoDataUrl),
          deviceId: tx.device_id,
          eventTime: tx.original_event_time,
          localTxId: tx.local_tx_id,
        });
        outcome = r.ok ? { ok: true, movementId: r.movement.id } : { ok: false, error: r.error };
      } else if (tx.movement_type === 'EMPLOYEE_EXIT') {
        const r = processEmployeeExit(db, actor, {
          movementId: payload.movementId ? String(payload.movementId) : undefined,
          employeeCode: payload.employeeCode ? String(payload.employeeCode) : undefined,
          gateLocation: String(payload.gateLocation || db.config.defaultGateLocation),
          exitRemarks: payload.exitRemarks ? String(payload.exitRemarks) : undefined,
          exitEvidencePhotoDataUrl: validatePhotoSize(payload.exitEvidencePhotoDataUrl),
          deviceId: tx.device_id,
          eventTime: tx.original_event_time,
        });
        outcome = r.ok ? { ok: true, movementId: r.movement.id } : { ok: false, error: r.error };
      } else if (tx.movement_type === 'VEHICLE_ENTRY') {
        const r = processVehicleEntry(db, actor, {
          vehicleNumber: String(payload.vehicleNumber || ''),
          vehicleType: String(payload.vehicleType || 'Utility'),
          driverName: String(payload.driverName || ''),
          driverMobile: String(payload.driverMobile || ''),
          helperName: payload.helperName ? String(payload.helperName) : undefined,
          transporter: String(payload.transporter || ''),
          purpose: String(payload.purpose || ''),
          linkedPassRef: payload.linkedPassRef ? String(payload.linkedPassRef) : undefined,
          gateLocation: String(payload.gateLocation || db.config.defaultGateLocation),
          remarks: payload.remarks ? String(payload.remarks) : undefined,
          evidencePhotoDataUrl: validatePhotoSize(payload.evidencePhotoDataUrl),
          deviceId: tx.device_id,
          eventTime: tx.original_event_time,
          localTxId: tx.local_tx_id,
        });
        outcome = r.ok ? { ok: true, movementId: r.movement.id } : { ok: false, error: r.error };
      } else if (tx.movement_type === 'VEHICLE_EXIT') {
        const r = processVehicleExit(db, actor, {
          movementId: String(payload.movementId || ''),
          gateLocation: String(payload.gateLocation || db.config.defaultGateLocation),
          exitRemarks: payload.exitRemarks ? String(payload.exitRemarks) : undefined,
          exitEvidencePhotoDataUrl: validatePhotoSize(payload.exitEvidencePhotoDataUrl),
          deviceId: tx.device_id,
          eventTime: tx.original_event_time,
        });
        outcome = r.ok ? { ok: true, movementId: r.movement.id } : { ok: false, error: r.error };
      } else if (tx.movement_type === 'CHALLAN_EXIT') {
        const r = processChallanExit(db, actor, {
          challanNo: String(payload.challanNo || ''),
          gateLocation: String(payload.gateLocation || db.config.defaultGateLocation),
          checkedQuantities: Array.isArray(payload.checkedQuantities) ? (payload.checkedQuantities as { equipmentId: string; checkedQty: number }[]) : [],
          driverAcknowledgement: payload.driverAcknowledgement ? String(payload.driverAcknowledgement) : undefined,
          remarks: payload.remarks ? String(payload.remarks) : undefined,
          evidencePhotoDataUrl: validatePhotoSize(payload.evidencePhotoDataUrl),
          deviceId: tx.device_id,
          eventTime: tx.original_event_time,
          localTxId: tx.local_tx_id,
        });
        outcome = r.ok ? { ok: true, movementId: r.movement.id } : { ok: false, error: r.error };
      } else if (tx.movement_type === 'CHALLAN_RETURN') {
        const r = processChallanReturn(db, actor, {
          challanNo: String(payload.challanNo || ''),
          securityInDate: String(payload.securityInDate || siteDay(tx.original_event_time)),
          conditionAtReturn: String(payload.conditionAtReturn || 'Good'),
          receivingPerson: String(payload.receivingPerson || ''),
          closureRemarks: payload.closureRemarks ? String(payload.closureRemarks) : undefined,
          gateLocation: String(payload.gateLocation || db.config.defaultGateLocation),
          exitEvidencePhotoDataUrl: validatePhotoSize(payload.exitEvidencePhotoDataUrl),
          deviceId: tx.device_id,
          eventTime: tx.original_event_time,
        });
        outcome = r.ok ? { ok: true, movementId: r.movement?.id } : { ok: false, error: r.error };
      }

      if (outcome.ok) {
        db.processedLocalTx[tx.local_tx_id] = {
          syncStatus: 'SYNCED',
          movementId: outcome.movementId,
          processedAt: new Date().toISOString(),
        };
        appendAudit(
          db,
          actor,
          'OFFLINE_SYNC',
          outcome.movementId || tx.local_tx_id,
          `Synchronized offline ${tx.movement_type} (${tx.local_tx_id}) preserving event time ${tx.original_event_time}.`,
          { deviceId: tx.device_id }
        );
        results.push({
          local_tx_id: tx.local_tx_id,
          sync_status: 'SYNCED',
          movementId: outcome.movementId,
        });
      } else {
        const conflict: ConflictRecord = {
          id: nextConflictId(),
          localTxId: tx.local_tx_id,
          deviceId: tx.device_id,
          operatorEmail: tx.operator_email,
          operatorName: tx.operator_name,
          movementType: tx.movement_type,
          originalEventTime: tx.original_event_time,
          reason: outcome.error || 'State conflict during offline synchronization.',
          payload,
          status: 'PENDING_ADMIN',
          createdAt: new Date().toISOString(),
        };
        db.conflicts.unshift(conflict);
        db.processedLocalTx[tx.local_tx_id] = {
          syncStatus: 'CONFLICT_REVIEW',
          conflictId: conflict.id,
          processedAt: new Date().toISOString(),
        };
        appendAudit(
          db,
          actor,
          'CONFLICT_DETECTED',
          conflict.id,
          `Offline sync conflict for ${tx.local_tx_id} (${tx.movement_type}): ${conflict.reason}`,
          { deviceId: tx.device_id }
        );
        results.push({
          local_tx_id: tx.local_tx_id,
          sync_status: 'CONFLICT_REVIEW',
          conflictId: conflict.id,
          error: conflict.reason,
        });
      }
    }

    saveDatabase(db);
    res.json({ results });
  });

  app.post('/api/conflicts/:id/resolve', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const db = loadDatabase();
    const conflict = db.conflicts.find((c) => c.id === req.params.id);
    if (!conflict) {
      res.status(404).json({ error: 'Conflict record not found.' });
      return;
    }
    if (conflict.status !== 'PENDING_ADMIN') {
      res.status(400).json({ error: 'Conflict has already been resolved.' });
      return;
    }
    const resolution = String(req.body?.resolution || 'KEEP_SERVER');
    const note = String(req.body?.resolutionNote || '').trim();
    if (note.length < 3) {
      res.status(400).json({ error: 'Resolution note is required.' });
      return;
    }

    if (resolution === 'KEEP_SERVER') {
      conflict.status = 'RESOLVED_KEPT_SERVER';
    } else if (resolution === 'DISMISS') {
      conflict.status = 'DISMISSED';
    } else if (resolution === 'APPLY_OFFLINE') {
      // Force-record as a closed/audited override entry for traceability
      const overrideMov: GateMovement = {
        id: nextMovementId(db, conflict.originalEventTime),
        localTxId: conflict.localTxId,
        category: conflict.movementType.startsWith('EMPLOYEE')
          ? 'EMPLOYEE'
          : conflict.movementType.startsWith('VEHICLE')
            ? 'VEHICLE'
            : 'TOOL_EQUIPMENT',
        direction: conflict.movementType.includes('EXIT') ? 'OUTWARD' : 'INWARD',
        status: 'CLOSED',
        gateLocation: String(conflict.payload.gateLocation || db.config.defaultGateLocation),
        operationMode: 'FIXED_DAILY',
        entryTime: conflict.originalEventTime,
        exitTime: conflict.originalEventTime,
        employeeCode: conflict.payload.employeeCode ? String(conflict.payload.employeeCode) : undefined,
        vehicleNumber: conflict.payload.vehicleNumber ? String(conflict.payload.vehicleNumber) : undefined,
        challanNo: conflict.payload.challanNo ? String(conflict.payload.challanNo) : undefined,
        warningStatus: 'NONE',
        remarks: `Admin conflict override (${conflict.id}): ${note}`,
        operatorEmail: conflict.operatorEmail,
        operatorName: conflict.operatorName,
        operatorRole: 'GATE_SUPERVISOR',
        deviceId: conflict.deviceId,
        syncStatus: 'SYNCED',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        updatedBy: req.user!.name,
        correctionReason: `Admin conflict override: ${note}`,
      };
      db.movements.unshift(overrideMov);
      conflict.status = 'RESOLVED_APPLIED_OFFLINE';
    }

    conflict.resolvedBy = req.user!.name;
    conflict.resolvedAt = new Date().toISOString();
    conflict.resolutionNote = note;

    appendAudit(
      db,
      req.user!,
      'CONFLICT_RESOLVED',
      conflict.id,
      `Resolved conflict ${conflict.id} (${conflict.status}): ${note}`,
      { deviceId: conflict.deviceId }
    );
    saveDatabase(db);
    res.json({ conflict });
  });

  app.patch('/api/admin/config', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const db = loadDatabase();
    if (Array.isArray(req.body?.gateLocations) && req.body.gateLocations.length > 0) {
      db.config.gateLocations = req.body.gateLocations.map((g: unknown) => String(g).trim()).filter(Boolean);
    }
    if (req.body?.defaultGateLocation) {
      db.config.defaultGateLocation = String(req.body.defaultGateLocation).trim();
    }
    if (req.body?.overdueHoursThreshold !== undefined) {
      db.config.overdueHoursThreshold = Math.max(1, Math.min(72, Number(req.body.overdueHoursThreshold) || 12));
    }
    if (req.body?.appsScriptWebAppUrl !== undefined) {
      const rawUrl = String(req.body.appsScriptWebAppUrl || '').trim();
      if (rawUrl) {
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol !== 'https:') {
            res.status(400).json({ error: 'Apps Script Web App URL must use https://.' });
            return;
          }
          db.config.appsScriptWebAppUrl = parsed.toString();
        } catch {
          res.status(400).json({ error: 'Invalid Apps Script Web App URL.' });
          return;
        }
      } else {
        db.config.appsScriptWebAppUrl = undefined;
      }
    }
    if (req.body?.googleSpreadsheetId !== undefined) {
      db.config.googleSpreadsheetId = String(req.body.googleSpreadsheetId || '').trim() || undefined;
    }
    if (req.body?.googleSpreadsheetTitle !== undefined) {
      db.config.googleSpreadsheetTitle = String(req.body.googleSpreadsheetTitle || '').trim() || undefined;
    }
    if (req.body?.googleDriveFolderId !== undefined) {
      db.config.googleDriveFolderId = String(req.body.googleDriveFolderId || '').trim() || undefined;
    }
    if (req.body?.googleDriveFolderName !== undefined) {
      db.config.googleDriveFolderName = String(req.body.googleDriveFolderName || '').trim() || undefined;
    }
    appendAudit(db, req.user!, 'CONFIG_UPDATED', 'GATE_CONFIG', 'Updated JTRWF Gate Portal & Workspace configuration.');
    saveDatabase(db);
    res.json({ config: db.config });
  });

  app.patch('/api/movements/:id/drive-evidence', requireAuth, (req: AuthenticatedRequest, res) => {
    const db = loadDatabase();
    const mov = db.movements.find((m) => m.id === req.params.id);
    if (!mov) {
      res.status(404).json({ error: 'Movement record not found.' });
      return;
    }
    const driveFileId = String(req.body?.driveFileId || '').trim();
    const rawLink = String(req.body?.driveWebViewLink || '').trim();
    if (!driveFileId || !rawLink) {
      res.status(400).json({ error: 'Drive file ID and link are required.' });
      return;
    }
    try {
      const parsed = new URL(rawLink);
      if (parsed.protocol !== 'https:') {
        res.status(400).json({ error: 'Drive link must use https://.' });
        return;
      }
    } catch {
      res.status(400).json({ error: 'Invalid Drive link URL.' });
      return;
    }
    mov.driveFileId = driveFileId;
    mov.driveWebViewLink = rawLink;
    mov.updatedAt = new Date().toISOString();
    mov.updatedBy = req.user!.name;
    appendAudit(db, req.user!, 'CORRECTION', mov.id, `Attached Google Drive evidence file ${driveFileId}.`);
    saveDatabase(db);
    res.json({ movement: mov });
  });

  app.get('/api/admin/diagnostics', requireAuth, requireAdmin, async (_req: AuthenticatedRequest, res) => {
    const started = performance.now();
    const db = loadDatabase();
    refreshOverdueStatuses(db);
    const canonicalPayload = {
      employees: db.employees,
      challans: db.challans,
      movements: db.movements,
      conflicts: db.conflicts,
      config: db.config,
      signOffs: db.signOffs,
    };
    const stateDigest = await digest(JSON.stringify(canonicalPayload));
    res.json({
      serverTime: new Date().toISOString(),
      serverProcessingMs: Math.max(1, Math.round((performance.now() - started) * 100) / 100),
      stateDigest,
      counts: {
        employees: db.employees.length,
        challans: db.challans.length,
        movements: db.movements.length,
        conflicts: db.conflicts.length,
        pendingConflicts: db.conflicts.filter((c) => c.status === 'PENDING_ADMIN').length,
        auditLogs: db.auditLogs.length,
        signOffs: db.signOffs.length,
        processedLocalTx: Object.keys(db.processedLocalTx || {}).length,
      },
      sequenceHealth: {
        nextMovementSeq: db.sequenceCounter,
        nextChallanSeq: db.challanSequenceCounter,
        fixedDailyCompliant: db.movements.every((m) => m.operationMode === 'FIXED_DAILY'),
      },
      workspaceLinks: {
        googleSpreadsheetId: db.config.googleSpreadsheetId,
        googleSpreadsheetTitle: db.config.googleSpreadsheetTitle,
        googleDriveFolderId: db.config.googleDriveFolderId,
        appsScriptWebAppUrl: db.config.appsScriptWebAppUrl,
      },
      environment: {
        hasPersistentSessionSecret: true,
        hasEnvPasscodes: Boolean(getEnvPasscode('ADMIN') && getEnvPasscode('GATE_SUPERVISOR')),
      },
    });
  });

  app.get('/api/admin/backup', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const db = loadDatabase();
    appendAudit(db, req.user!, 'BACKUP_EXPORTED', 'PORTAL_DB', 'Exported complete JSON portal backup.');
    saveDatabase(db);
    const { credentials: _omitted, ...safeSnapshot } = db;
    res.json({
      exportedAt: new Date().toISOString(),
      exportedBy: req.user!.name,
      portal: 'BALSONS_JTRWF_GATE_ENTRY_PORTAL',
      data: safeSnapshot,
    });
  });

  app.post('/api/admin/restore', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const backup = req.body?.data;
    if (!backup || !Array.isArray(backup.movements) || !Array.isArray(backup.challans) || !Array.isArray(backup.employees)) {
      res.status(400).json({ error: 'Invalid backup snapshot structure.' });
      return;
    }
    const db = loadDatabase();
    for (const key of ['sequenceCounter','challanSequenceCounter'] as const) {
      if (Number.isSafeInteger(backup[key])) db[key] = Math.max(db[key], backup[key]);
    }
    db.employees = backup.employees;
    db.challans = backup.challans;
    db.movements = backup.movements;
    db.conflicts = Array.isArray(backup.conflicts) ? backup.conflicts : [];
    db.auditLogs = Array.isArray(backup.auditLogs) ? backup.auditLogs : [];
    if (backup.config) db.config = backup.config;
    db.signOffs = Array.isArray(backup.signOffs) ? backup.signOffs : [];
    db.processedLocalTx = backup.processedLocalTx || {};
    appendAudit(db, req.user!, 'BACKUP_RESTORED', 'PORTAL_DB', 'Restored portal state from JSON backup.');
    saveDatabase(db);
    res.json({ ok: true });
  });

  app.get('/api/admin/apps-script-bundle', requireAuth, requireAdmin, (_req: AuthenticatedRequest, res) => {
    try {
      const codeGs="/**\n * BALSONS JTRWF Gate Entry Portal - Google Apps Script Production Backend\n * Implements LockService-protected ID generation, Fixed Daily Gate Operation,\n * Google Sheets Registers, Google Drive Evidence Folder, and Idempotent Sync.\n */\n\nvar PROJECT_CODE = 'JTRWF';\nvar EVIDENCE_FOLDER_NAME = 'BALSONS JTRWF Gate Evidence';\nvar REQUIRED_SHEETS = [\n  'Movements',\n  'Asset_Challans',\n  'Employees_Clearance',\n  'Audit_History',\n  'Conflicts',\n  'SignOffs',\n  'Processed_Local_Tx'\n];\n\nfunction getSpreadsheet_() {\n  var propId = PropertiesService.getScriptProperties().getProperty('JTRWF_SPREADSHEET_ID');\n  if (propId) {\n    return SpreadsheetApp.openById(propId);\n  }\n  var active = SpreadsheetApp.getActiveSpreadsheet();\n  if (active) return active;\n  var created = SpreadsheetApp.create('BALSONS JTRWF Gate Registers');\n  PropertiesService.getScriptProperties().setProperty('JTRWF_SPREADSHEET_ID', created.getId());\n  ensureSheetsExist_(created);\n  return created;\n}\n\nfunction ensureSheetsExist_(ss) {\n  REQUIRED_SHEETS.forEach(function (name) {\n    if (!ss.getSheetByName(name)) {\n      ss.insertSheet(name);\n    }\n  });\n}\n\nfunction getOrCreateEvidenceFolder_() {\n  var folderId = PropertiesService.getScriptProperties().getProperty('JTRWF_EVIDENCE_FOLDER_ID');\n  if (folderId) {\n    try {\n      var existing = DriveApp.getFolderById(folderId);\n      if (existing && !existing.isTrashed()) return existing;\n    } catch (e) {}\n  }\n  var folders = DriveApp.getFoldersByName(EVIDENCE_FOLDER_NAME);\n  if (folders.hasNext()) {\n    var f = folders.next();\n    PropertiesService.getScriptProperties().setProperty('JTRWF_EVIDENCE_FOLDER_ID', f.getId());\n    return f;\n  }\n  var created = DriveApp.createFolder(EVIDENCE_FOLDER_NAME);\n  PropertiesService.getScriptProperties().setProperty('JTRWF_EVIDENCE_FOLDER_ID', created.getId());\n  return created;\n}\n\nfunction jsonResponse_(obj) {\n  return ContentService\n    .createTextOutput(JSON.stringify(obj))\n    .setMimeType(ContentService.MimeType.JSON);\n}\n\nfunction doGet(e) {\n  var action = (e && e.parameter && e.parameter.action) ? e.parameter.action : 'health';\n  if (action === 'health') {\n    var ss = getSpreadsheet_();\n    return jsonResponse_({\n      ok: true,\n      service: 'BALSONS JTRWF Apps Script Gate Backend',\n      projectCode: PROJECT_CODE,\n      operationMode: 'FIXED_DAILY',\n      spreadsheetId: ss.getId(),\n      timestamp: new Date().toISOString()\n    });\n  }\n  if (action === 'getRegisters') {\n    var ssRead = getSpreadsheet_();\n    ensureSheetsExist_(ssRead);\n    return jsonResponse_({\n      ok: true,\n      spreadsheetId: ssRead.getId(),\n      movements: ssRead.getSheetByName('Movements').getDataRange().getValues(),\n      challans: ssRead.getSheetByName('Asset_Challans').getDataRange().getValues(),\n      auditHistory: ssRead.getSheetByName('Audit_History').getDataRange().getValues()\n    });\n  }\n  return jsonResponse_({ ok: false, error: 'Unknown GET action: ' + action });\n}\n\nfunction doPost(e) {\n  var lock = LockService.getScriptLock();\n  lock.waitLock(20000);\n  try {\n    var payload = JSON.parse((e && e.postData && e.postData.contents) ? e.postData.contents : '{}');\n    var action = payload.action || '';\n    var ss = getSpreadsheet_();\n    ensureSheetsExist_(ss);\n\n    if (action === 'syncPortalSnapshot') {\n      var movSheet = ss.getSheetByName('Movements');\n      var chSheet = ss.getSheetByName('Asset_Challans');\n      var audSheet = ss.getSheetByName('Audit_History');\n      var signSheet = ss.getSheetByName('SignOffs');\n\n      var movements = Array.isArray(payload.movements) ? payload.movements : [];\n      var challans = Array.isArray(payload.challans) ? payload.challans : [];\n      var auditLogs = Array.isArray(payload.auditLogs) ? payload.auditLogs : [];\n      var signOffs = Array.isArray(payload.signOffs) ? payload.signOffs : [];\n\n      writeTable_(movSheet, [\n        ['Movement ID', 'Local Tx ID', 'Category', 'Direction', 'Status', 'Gate Location', 'Subject', 'Entry Time', 'Exit Time', 'Warning', 'Operator', 'Device ID', 'Sync Status', 'Remarks']\n      ].concat(movements.map(function (m) {\n        return [\n          m.id || '',\n          m.localTxId || '',\n          m.category || '',\n          m.direction || '',\n          m.status || '',\n          m.gateLocation || '',\n          m.employeeName || m.vehicleNumber || m.challanNo || '',\n          m.entryTime || '',\n          m.exitTime || '',\n          m.warningStatus || 'NONE',\n          m.operatorName || '',\n          m.deviceId || '',\n          m.syncStatus || '',\n          m.remarks || ''\n        ];\n      })));\n\n      writeTable_(chSheet, [\n        ['Challan No', 'Date', 'Class', 'Status', 'From', 'To', 'Vehicle', 'Driver', 'Approval Ref', 'Gate Entry No', 'Security In Date', 'Closure Status']\n      ].concat(challans.map(function (c) {\n        return [\n          c.challanNo || '',\n          c.challanDate || '',\n          c.movementClass || '',\n          c.status || '',\n          c.assetFrom || '',\n          c.assetTo || '',\n          c.vehicleNumber || '',\n          c.driverName || '',\n          c.approvalReference || '',\n          c.gateMovementId || '',\n          c.securityInDate || '',\n          c.gateClosureStatus || ''\n        ];\n      })));\n\n      writeTable_(audSheet, [\n        ['Audit ID', 'Timestamp', 'Actor', 'Role', 'Action', 'Target', 'Details']\n      ].concat(auditLogs.map(function (a) {\n        return [a.id || '', a.timestamp || '', a.actorName || '', a.actorRole || '', a.action || '', a.targetId || '', a.details || ''];\n      })));\n\n      writeTable_(signSheet, [\n        ['Role', 'Signed By', 'Email', 'Signed At', 'Remarks']\n      ].concat(signOffs.map(function (s) {\n        return [s.role || '', s.signedByName || '', s.signedByEmail || '', s.signedAt || '', s.remarks || ''];\n      })));\n\n      return jsonResponse_({\n        ok: true,\n        spreadsheetId: ss.getId(),\n        syncedMovements: movements.length,\n        syncedChallans: challans.length\n      });\n    }\n\n    if (action === 'uploadEvidence') {\n      var folder = getOrCreateEvidenceFolder_();\n      var base64Data = String(payload.base64Data || '');\n      var fileName = String(payload.fileName || ('gate-evidence-' + Date.now() + '.jpg'));\n      var mimeType = String(payload.mimeType || 'image/jpeg');\n      var decoded = Utilities.base64Decode(base64Data);\n      var blob = Utilities.newBlob(decoded, mimeType, fileName);\n      var file = folder.createFile(blob);\n      return jsonResponse_({\n        ok: true,\n        fileId: file.getId(),\n        webViewLink: file.getUrl()\n      });\n    }\n\n    return jsonResponse_({ ok: false, error: 'Unsupported action: ' + action });\n  } catch (err) {\n    return jsonResponse_({ ok: false, error: String(err && err.message ? err.message : err) });\n  } finally {\n    lock.releaseLock();\n  }\n}\n\nfunction writeTable_(sheet, rows) {\n  sheet.clearContents();\n  if (!rows || rows.length === 0) return;\n  sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);\n}\n";
      const appsscriptJson="{\n  \"timeZone\": \"Asia/Kolkata\",\n  \"dependencies\": {},\n  \"exceptionLogging\": \"STACKDRIVER\",\n  \"runtimeVersion\": \"V8\",\n  \"webapp\": {\n    \"executeAs\": \"USER_DEPLOYING\",\n    \"access\": \"ANYONE_ANONYMOUS\"\n  },\n  \"oauthScopes\": [\n    \"https://www.googleapis.com/auth/spreadsheets\",\n    \"https://www.googleapis.com/auth/drive.file\"\n  ]\n}\n";
      const deployGuide="# BALSONS JTRWF Gate Portal \u2014 Google Apps Script Production Deployment\n\n1. Open https://script.google.com and create a new Apps Script project named `BALSONS JTRWF Gate Portal Backend`.\n2. Replace `Code.gs` with `/apps-script/Code.gs` and update `appsscript.json` with `/apps-script/appsscript.json`.\n3. Click **Deploy -> New deployment -> Web app**:\n   - Execute as: `Me`\n   - Who has access: `Anyone` (or `Anyone within BALSONS organization` when using Workspace domain auth)\n4. Copy the generated `https://script.google.com/macros/s/.../exec` Web App URL.\n5. In the **BALSONS JTRWF Gate Portal**, sign in as **Admin**, open **Reports & Audit -> Workspace & Apps Script**, paste the Web App URL, and click **Test & Save Apps Script Connection**.\n";
      res.json({ codeGs, appsscriptJson, deployGuide });
    } catch {
      res.status(500).json({ error: 'Unable to load Apps Script deployment files from server.' });
    }
  });

  app.post('/api/admin/employees/sync-from-sheet', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const incoming = req.body?.employees;
    if (!Array.isArray(incoming) || incoming.length === 0) {
      res.status(400).json({ error: 'Employees_Clearance sheet contains no valid employee rows.' });
      return;
    }

    const sanitized: EmployeeReference[] = [];
    const seen = new Set<string>();
    for (const row of incoming) {
      const code = String(row?.employeeCode || '').trim().toUpperCase();
      const name = String(row?.name || '').trim();
      if (!code || !name || seen.has(code)) {
        res.status(400).json({error:'Missing name or missing/duplicate employee code. No changes saved.'});return;
      }
      seen.add(code);
      const indRaw = String(row?.inductionStatus || '').trim().toUpperCase();
      const credRaw = String(row?.credentialStatus || '').trim().toUpperCase();
      const dates=[row.inductionExpiryDate,row.credentialExpiryDate];
      if (![indRaw,credRaw].every(x=>['VALID','EXPIRED'].includes(x)) || !dates.every(x=>typeof x==='string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10)===x)) {
        res.status(400).json({error:'Check '+code+' clearance. Supply VALID or EXPIRED and both dates as YYYY-MM-DD.'});return;
      }
      sanitized.push({
        employeeCode: code,
        name,
        department: String(row?.department || 'Operations').trim(),
        designation: String(row?.designation || 'Site Personnel').trim(),
        inductionStatus: indRaw === 'EXPIRED' ? 'EXPIRED' : 'VALID',
        inductionExpiryDate: String(row?.inductionExpiryDate).trim(),
        credentialStatus: credRaw === 'EXPIRED' ? 'EXPIRED' : 'VALID',
        credentialExpiryDate: String(row?.credentialExpiryDate).trim(),
        clearanceNote: String(row?.clearanceNote || 'Synced from Google Sheets Employees_Clearance').trim(),
      });
    }

    if (sanitized.length === 0) {
      res.status(400).json({ error: 'No valid rows with Emp Code and Name found.' });
      return;
    }

    const db = loadDatabase();
    if(req.body?.append===true){
      if(db.employees.some(e=>seen.has(e.employeeCode.toUpperCase()))){res.status(409).json({error:'Employee code already registered. No rows added.'});return;}
      db.employees.push(...sanitized);
    }else{
      if(db.movements.some(m=>m.category==='EMPLOYEE' && m.status!=='CLOSED' && !seen.has(m.employeeCode||''))){res.status(409).json({error:'Roster would remove an employee with an open movement.'});return;}
      db.employees = sanitized;
    }
    appendAudit(
      db,
      req.user!,
      'CONFIG_UPDATED',
      'EMPLOYEES_CLEARANCE',
      `Synced ${sanitized.length} employee clearance record(s) via ${req.body?.append ? 'local import' : 'Google Sheet'}.`
    );
    saveDatabase(db);
    res.json({ count: sanitized.length });
  });

  app.post('/api/audit/report-export', requireAuth, (req: AuthenticatedRequest, res) => {
    const db = loadDatabase();
    const reportName = String(req.body?.reportName || 'Gate Report');
    const format = String(req.body?.format || 'CSV');
    appendAudit(db, req.user!, 'REPORT_EXPORTED', reportName, `Exported ${reportName} as ${format}.`);
    saveDatabase(db);
    res.json({ ok: true });
  });

  app.post('/api/signoff', requireAuth, (req: AuthenticatedRequest, res) => {
    const db = loadDatabase();
    const remarks = String(req.body?.remarks || '').trim() || 'Verified all Gate Portal acceptance checks.';
    const role = req.user!.role;
    const filtered = db.signOffs.filter((s) => s.role !== role);
    const record = {
      role,
      signedByName: req.user!.name,
      signedByEmail: req.user!.email,
      signedAt: new Date().toISOString(),
      remarks,
      checklistPassed: true,
    };
    filtered.push(record);
    db.signOffs = filtered;
    appendAudit(
      db,
      req.user!,
      'HANDOVER_SIGNOFF',
      role,
      `${role === 'ADMIN' ? 'Admin' : 'Gate Supervisor'} digital handover sign-off completed by ${req.user!.name}.`
    );
    saveDatabase(db);
    res.json({ signOffs: db.signOffs });
  });

 return async(method,path,body,authorization)=>{
  for(const route of routes){
   if(method.toLowerCase()!==route.m)continue
   const parts=path.split('/'),pattern=route.path.split('/')
   if(pattern.length!==parts.length||pattern.some((x,i)=>!x.startsWith(':')&&x!==parts[i]))continue
   const params={}
   pattern.forEach((x,i)=>{if(x.startsWith(':'))params[x.slice(1)]=decodeURIComponent(parts[i])})
   let status=200,result,idx=0
   const req={body,params,headers:{authorization}}
   const res={status(n){status=n;return res},json(v){result=v},setHeader(){}}
   const next=()=>route.handlers[idx++](req,res,next)
   await next()
   if(path==='/api/auth/login'){state.attempts=[...loginAttempts];dirty=true}
   if(result===undefined)throw Error('Missing response')
   return {result,status,dirty}
  }
  return {result:{error:'Unknown route'},status:404,dirty:false}
 }
}
