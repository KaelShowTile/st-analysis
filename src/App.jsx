import { useEffect, useState } from 'react';
import { Home, LayoutDashboard, Settings as SettingsIcon, Sun, Moon, Receipt, BarChart2, LogOut, Box, Calculator, Package, Loader2, Users, Database, Eye, EyeOff, RefreshCw, AlertTriangle } from 'lucide-react';
import { getDb, getDbPath, getSetting } from './db/Database';
import { invoke } from '@tauri-apps/api/core';
import { appDataDir, join, dirname } from '@tauri-apps/api/path';
import { copyFile, mkdir, readDir, remove, exists } from '@tauri-apps/plugin-fs';
import { load } from '@tauri-apps/plugin-store';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { listen } from '@tauri-apps/api/event';
import './App.css';
import Dashboard from './pages/Dashboard';
import Inventory from './pages/Inventory';
import Products from './pages/Products';
import Sales from './pages/Sales';
import Reports from './pages/Reports';
import Containers from './pages/Containers';
import Settings from './pages/Settings';
import Login from './pages/Login';
import CostReport from './pages/CostReport';
import Customers from './pages/Customers';
import { fetchProductFeeds } from './utils/productFeeds';
import { initSyncService, triggerFullSync } from './utils/syncService';

function App() {
  const [activeTab, setActiveTab] = useState('dashboard');
  const [selectedReportId, setSelectedReportId] = useState(null);
  const [selectedShipmentId, setSelectedShipmentId] = useState(null);
  const [theme, setTheme] = useState('light');
  const [dbReady, setDbReady] = useState(false);
  const [dbError, setDbError] = useState(false);
  const [dbErrorMessage, setDbErrorMessage] = useState('');
  const [initStatus, setInitStatus] = useState('Initializing system...');
  const [recoveryTursoUrl, setRecoveryTursoUrl] = useState('');
  const [recoveryTursoToken, setRecoveryTursoToken] = useState('');
  const [showRecoveryToken, setShowRecoveryToken] = useState(false);
  const [resetLocalCache, setResetLocalCache] = useState(false);
  const [deleteMirrorAndQueue, setDeleteMirrorAndQueue] = useState(false);
  const [savingRecovery, setSavingRecovery] = useState(false);

  const [currentUser, setCurrentUser] = useState(() => {
    const saved = localStorage.getItem('currentUser');
    return saved ? JSON.parse(saved) : null;
  });

  useEffect(() => {
    let unlistenProgress = null;
    let isMounted = true;

    // Listen to custom window events (dispatched from JS modules)
    const handleWindowEvent = (e) => {
      if (isMounted && e.detail) {
        setInitStatus(e.detail);
      }
    };
    window.addEventListener('init-progress', handleWindowEvent);

    const initDb = async () => {
      try {
        // Listen to Tauri IPC events from Rust
        try {
          unlistenProgress = await listen('init-progress', (event) => {
            if (isMounted && event.payload) {
              setInitStatus(event.payload);
            }
          });
        } catch (eventErr) {
          console.warn("Could not attach init-progress listener:", eventErr);
        }

        // Automatic DB Backup
        if (!sessionStorage.getItem('backup_done')) {
          setInitStatus('Backing up local database...');
          try {
            const appDir = await appDataDir();
            const customDb = await getDbPath();
            const dbPath = customDb ? customDb : await join(appDir, 'inventory.db');
            if (await exists(dbPath)) {
              let backupDir;
              if (customDb) {
                const dbDir = await dirname(customDb);
                backupDir = await join(dbDir, 'backups');
              } else {
                backupDir = await join(appDir, 'backups');
              }

              if (!(await exists(backupDir))) {
                await mkdir(backupDir, { recursive: true });
              }

              const timestamp = Date.now();
              const backupPath = await join(backupDir, `inventory_backup_${timestamp}.db`);
              await copyFile(dbPath, backupPath);

              // Cleanup old backups (keep latest 10)
              const files = await readDir(backupDir);
              const backups = files.filter(f => f.name && f.name.startsWith('inventory_backup_') && f.name.endsWith('.db'));
              backups.sort((a, b) => b.name.localeCompare(a.name)); // sort descending (newest first)

              if (backups.length > 10) {
                const toDelete = backups.slice(10);
                for (const f of toDelete) {
                  await remove(await join(backupDir, f.name));
                }
              }
              sessionStorage.setItem('backup_done', 'true');
            }
          } catch (backupErr) {
            console.error("Backup failed:", backupErr);
          }
        }

        setInitStatus('Initializing system...');
        const db = await getDb();

        setInitStatus('Loading user settings...');
        const result = await db.select("SELECT value FROM settings WHERE key = 'theme'");
        if (result.length > 0) {
          const savedTheme = result[0].value;
          setTheme(savedTheme !== 'system' ? savedTheme : 'light');
        }

        // Refresh current user permissions from DB to handle newly added permissions
        if (currentUser) {
          setInitStatus('Checking user permissions...');
          const freshUser = await db.select("SELECT * FROM users WHERE id = $1", [currentUser.id]);
          if (freshUser.length > 0) {
            let updatedPermissions = JSON.parse(freshUser[0].permissions);
            let changed = false;
            if (updatedPermissions.admin && (!updatedPermissions.costReport || !updatedPermissions.costReport.read)) {
                updatedPermissions.costReport = { read: true, write: true };
                changed = true;
            }
            if (changed) {
                await db.execute("UPDATE users SET permissions = $1 WHERE id = $2", [JSON.stringify(updatedPermissions), currentUser.id]);
            }
            const updatedUser = { ...freshUser[0], permissions: updatedPermissions };
            setCurrentUser(updatedUser);
            localStorage.setItem('currentUser', JSON.stringify(updatedUser));
          }
        }

        setInitStatus('Loading product feeds...');
        fetchProductFeeds();

        try {
          const tz = await getSetting('timezone');
          if (tz) window.__USER_TZ__ = tz;
        } catch (e) { }

        setInitStatus('Finalizing startup...');
        setDbReady(true);
        initSyncService();
        triggerFullSync();
      } catch (err) {
        console.error("Failed to initialize DB:", err);
        const errMsg = err?.message || String(err || '');
        setDbErrorMessage(errMsg);
        if (/no such table/i.test(errMsg)) {
          setResetLocalCache(true);
        }
        try {
          const store = await load('settings.json', { autoSave: false });
          setRecoveryTursoUrl((await store.get('turso_url')) || '');
          setRecoveryTursoToken((await store.get('turso_token')) || '');
        } catch (storeErr) {
          console.warn("Could not load Turso settings for recovery UI:", storeErr);
        }
        setDbError(true);
      }
    };
    initDb();

    return () => {
      isMounted = false;
      window.removeEventListener('init-progress', handleWindowEvent);
      if (unlistenProgress) unlistenProgress();
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const toggleTheme = async () => {
    const newTheme = theme === 'light' ? 'dark' : 'light';
    setTheme(newTheme);
    try {
      const db = await getDb();
      await db.execute("UPDATE settings SET value = $1 WHERE key = 'theme'", [newTheme]);
    } catch (err) {
      console.error(err);
    }
  };

  const handleLogin = (user) => {
    localStorage.setItem('currentUser', JSON.stringify(user));
    setCurrentUser(user);
    setActiveTab('dashboard');
  };

  const navigateTo = (tab, payload = null) => {
    if (tab === 'reports' || tab === 'cost-report') {
      setSelectedReportId(payload);
    } else if (tab === 'containers' && payload && payload.shipmentId) {
      setSelectedShipmentId(payload.shipmentId);
    }
    setActiveTab(tab);
  };

  const handleLogout = () => {
    localStorage.removeItem('currentUser');
    setCurrentUser(null);
  };

  const handleSaveRecoveryTurso = async (e) => {
    e.preventDefault();
    const cleanUrl = (recoveryTursoUrl || '').trim();
    const cleanToken = (recoveryTursoToken || '').trim();
    if (!cleanUrl || !cleanToken) {
      alert("Please enter both Turso Database URL and Auth Token.");
      return;
    }

    setSavingRecovery(true);
    try {
      const store = await load('settings.json', { autoSave: false });
      await store.set('db_type', 'turso');
      await store.set('turso_url', cleanUrl);
      await store.set('turso_token', cleanToken);
      await store.save();

      // Clean up local replica / mirror / queue databases if requested (or uninitialized replica)
      try {
        const appDir = await appDataDir();
        const mirrorPath = await join(appDir, 'mirror.db');
        const replicaPath = await join(appDir, 'turso_replica.db');
        const queuePath = await join(appDir, 'queue.db');
        const mirrorExists = await exists(mirrorPath);

        const shouldDeleteReplica = resetLocalCache || !mirrorExists;
        const shouldDeleteMirrorAndQueue = deleteMirrorAndQueue || resetLocalCache;

        if (shouldDeleteReplica || shouldDeleteMirrorAndQueue) {
          try {
            await invoke('delete_local_sync_dbs', {
              appDir,
              deleteReplica: shouldDeleteReplica,
              deleteMirrorAndQueue: shouldDeleteMirrorAndQueue
            });
          } catch (invokeErr) {
            console.warn("Rust delete_local_sync_dbs fallback to fs remove:", invokeErr);
            const removeIfExists = async (p) => {
              try {
                if (await exists(p)) await remove(p);
              } catch (_) { }
            };
            if (shouldDeleteReplica) {
              await removeIfExists(replicaPath);
              await removeIfExists(`${replicaPath}-wal`);
              await removeIfExists(`${replicaPath}-shm`);
              await removeIfExists(`${replicaPath}-info`);
            }
            if (shouldDeleteMirrorAndQueue) {
              await removeIfExists(mirrorPath);
              await removeIfExists(`${mirrorPath}-wal`);
              await removeIfExists(`${mirrorPath}-shm`);
              await removeIfExists(queuePath);
              await removeIfExists(`${queuePath}-wal`);
              await removeIfExists(`${queuePath}-shm`);
            }
          }
        }
      } catch (cleanErr) {
        console.warn("Local database cleanup warning:", cleanErr);
      }

      window.location.reload();
    } catch (err) {
      console.error("Failed to save Turso recovery settings:", err);
      alert("Failed to save Turso settings: " + (err?.message || err));
      setSavingRecovery(false);
    }
  };

  if (dbError) {
    return (
      <div style={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        minHeight: '100vh',
        padding: '24px',
        color: 'var(--text-color)',
        backgroundColor: 'var(--bg-color)'
      }}>
        <div style={{
          width: '100%',
          maxWidth: '520px',
          backgroundColor: 'var(--surface-color, #ffffff)',
          border: '1px solid var(--border-color, #e2e8f0)',
          borderRadius: '12px',
          padding: '28px',
          boxShadow: '0 10px 25px rgba(0, 0, 0, 0.08)'
        }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', marginBottom: '16px' }}>
            <AlertTriangle size={24} color="#ef4444" style={{ flexShrink: 0, marginTop: '2px' }} />
            <div>
              <h2 style={{ margin: '0 0 6px 0', fontSize: '18px', fontWeight: 600 }}>
                Database Connection Failed
              </h2>
              <p style={{ margin: 0, fontSize: '14px', color: '#64748b', lineHeight: 1.5 }}>
                Can not connect the database, please check if the database is available.
              </p>
            </div>
          </div>

          {dbErrorMessage && (
            <div style={{
              marginBottom: '20px',
              padding: '10px 12px',
              borderRadius: '6px',
              backgroundColor: 'rgba(239, 68, 68, 0.08)',
              border: '1px solid rgba(239, 68, 68, 0.25)',
              color: '#dc2626',
              fontSize: '12px',
              wordBreak: 'break-word',
              fontFamily: 'monospace'
            }}>
              {dbErrorMessage}
            </div>
          )}

          <form onSubmit={handleSaveRecoveryTurso} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '14px', fontWeight: 600, paddingTop: '4px', borderTop: '1px solid var(--border-color, #e2e8f0)' }}>
              <Database size={16} color="var(--primary-color, #2563eb)" />
              <span>Turso Database Settings</span>
            </div>

            <div>
              <label style={{ display: 'block', marginBottom: '6px', fontSize: '13px', fontWeight: 500 }}>
                Turso Database URL
              </label>
              <input
                type="text"
                value={recoveryTursoUrl}
                onChange={(e) => setRecoveryTursoUrl(e.target.value)}
                placeholder="libsql://your-database.turso.io"
                disabled={savingRecovery}
                style={{
                  width: '100%',
                  padding: '9px 12px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-color, #cbd5e1)',
                  backgroundColor: 'var(--bg-color, #fff)',
                  color: 'var(--text-color, #1e293b)',
                  fontSize: '13px',
                  boxSizing: 'border-box'
                }}
              />
            </div>

            <div>
              <label style={{ display: 'block', marginBottom: '6px', fontSize: '13px', fontWeight: 500 }}>
                Turso Auth Token
              </label>
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <input
                  type={showRecoveryToken ? 'text' : 'password'}
                  value={recoveryTursoToken}
                  onChange={(e) => setRecoveryTursoToken(e.target.value)}
                  placeholder="eyJhbGci..."
                  disabled={savingRecovery}
                  style={{
                    width: '100%',
                    padding: '9px 38px 9px 12px',
                    borderRadius: '6px',
                    border: '1px solid var(--border-color, #cbd5e1)',
                    backgroundColor: 'var(--bg-color, #fff)',
                    color: 'var(--text-color, #1e293b)',
                    fontSize: '13px',
                    boxSizing: 'border-box'
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowRecoveryToken(prev => !prev)}
                  title={showRecoveryToken ? 'Hide token' : 'Show token'}
                  style={{
                    position: 'absolute',
                    right: '8px',
                    background: 'none',
                    border: 'none',
                    cursor: 'pointer',
                    color: '#64748b',
                    padding: '4px',
                    display: 'flex',
                    alignItems: 'center'
                  }}
                >
                  {showRecoveryToken ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: '#64748b', cursor: 'pointer', userSelect: 'none' }}>
                <input
                  type="checkbox"
                  checked={deleteMirrorAndQueue}
                  onChange={(e) => setDeleteMirrorAndQueue(e.target.checked)}
                  disabled={savingRecovery}
                />
                <span>Delete mirror database &amp; queue database (clears local mirror.db &amp; queue.db to avoid sync conflicts)</span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: '#64748b', cursor: 'pointer', userSelect: 'none' }}>
                <input
                  type="checkbox"
                  checked={resetLocalCache}
                  onChange={(e) => setResetLocalCache(e.target.checked)}
                  disabled={savingRecovery}
                />
                <span>Reset local replica cache before reconnecting (recommended if database schema failed to initialize)</span>
              </label>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '6px' }}>
              <button
                type="button"
                onClick={() => window.location.reload()}
                disabled={savingRecovery}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '9px 14px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-color, #cbd5e1)',
                  backgroundColor: 'transparent',
                  color: 'var(--text-color, #334155)',
                  fontSize: '13px',
                  fontWeight: 500,
                  cursor: savingRecovery ? 'not-allowed' : 'pointer'
                }}
              >
                <RefreshCw size={15} />
                Retry
              </button>
              <button
                type="submit"
                disabled={savingRecovery}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '9px 16px',
                  borderRadius: '6px',
                  border: 'none',
                  backgroundColor: 'var(--primary-color, #2563eb)',
                  color: '#ffffff',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: savingRecovery ? 'not-allowed' : 'pointer',
                  opacity: savingRecovery ? 0.7 : 1
                }}
              >
                {savingRecovery ? <Loader2 size={15} className="spin" /> : null}
                {savingRecovery ? 'Saving...' : 'Save & Reconnect'}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  if (!dbReady) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', height: '100vh', gap: '16px', color: 'var(--text-color)', backgroundColor: 'var(--bg-color)' }}>
        <Loader2 size={40} className="spin" color="var(--primary-color)" />
        <div style={{ fontSize: '18px', fontWeight: 500 }}>{initStatus}</div>
      </div>
    );
  }

  if (!currentUser) {
    return <Login onLogin={handleLogin} />;
  }

  const p = currentUser.permissions;

  return (
    <div className="app-container">
      <div className="topbar">
        <div className="topbar-left">
          <div className="logo">ShowTile</div>
          <ul className="nav-menu">
            <li className={`nav-item ${activeTab === 'dashboard' ? 'active' : ''}`} onClick={() => navigateTo('dashboard')}>
              <Home size={18} />
              Dashboard
            </li>
            
            {p.products?.read && (
              <li className={`nav-item ${activeTab === 'products' ? 'active' : ''}`} onClick={() => navigateTo('products')}>
                <Package size={18} />
                Products
              </li>
            )}
            {p.inventory?.read && (
              <li className={`nav-item ${activeTab === 'inventory' ? 'active' : ''}`} onClick={() => navigateTo('inventory')}>
                <LayoutDashboard size={18} />
                Inventory
              </li>
            )}
            {p.sales?.read && (
              <li className={`nav-item ${activeTab === 'sales' ? 'active' : ''}`} onClick={() => navigateTo('sales')}>
                <Receipt size={18} />
                Sales
              </li>
            )}
            {(p.admin || p.customers?.read) && (
              <li className={`nav-item ${activeTab === 'customers' ? 'active' : ''}`} onClick={() => navigateTo('customers')}>
                <Users size={18} />
                Customers
              </li>
            )}
            {p.reports?.read && (
              <li className={`nav-item ${activeTab === 'reports' ? 'active' : ''}`} onClick={() => navigateTo('reports')}>
                <BarChart2 size={18} />
                Reports
              </li>
            )}
            {(p.containerDashboard?.read || p.shipmentOrders?.read || p.purchaseOrders?.read || p.containerList?.read || p.shippers?.read || p.comingProducts?.read || p.comingContainer?.read || p.orderBatches?.read) && (
              <li className={`nav-item ${activeTab === 'containers' ? 'active' : ''}`} onClick={() => navigateTo('containers')}>
                <Box size={18} />
                Containers
              </li>
            )}
            {p.costReport?.read && (
              <li className={`nav-item ${activeTab === 'accounting' ? 'active' : ''}`} onClick={() => navigateTo('accounting')}>
                <Calculator size={18} />
                Accounting
              </li>
            )}
            {p.settings?.read && (
              <li className={`nav-item ${activeTab === 'settings' ? 'active' : ''}`} onClick={() => navigateTo('settings')}>
                <SettingsIcon size={18} />
                Settings
              </li>
            )}
          </ul>
        </div>
        <div className="topbar-right" style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-color)' }}>
            {currentUser.username}
          </div>
          <button className="theme-toggle" onClick={toggleTheme}>
            {theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}
          </button>
          <button className="theme-toggle" onClick={handleLogout} title="Logout">
            <LogOut size={18} />
          </button>
        </div>
      </div>
      <div className="main-content">
        <div className="content-area">
          <div style={{ display: activeTab === 'dashboard' ? 'block' : 'none', height: '100%' }}>
            <Dashboard currentUser={currentUser} onNavigate={navigateTo} isActive={activeTab === 'dashboard'} />
          </div>
          
          {p.products?.read && (
            <div style={{ display: activeTab === 'products' ? 'block' : 'none', height: '100%' }}>
              <Products currentUser={currentUser} isActive={activeTab === 'products'} />
            </div>
          )}
          {p.inventory?.read && (
            <div style={{ display: activeTab === 'inventory' ? 'block' : 'none', height: '100%' }}>
              <Inventory currentUser={currentUser} isActive={activeTab === 'inventory'} />
            </div>
          )}
          {p.sales?.read && (
            <div style={{ display: activeTab === 'sales' ? 'block' : 'none', height: '100%' }}>
              <Sales currentUser={currentUser} isActive={activeTab === 'sales'} />
            </div>
          )}
          {(p.admin || p.customers?.read) && (
            <div style={{ display: activeTab === 'customers' ? 'block' : 'none', height: '100%' }}>
              <Customers currentUser={currentUser} isActive={activeTab === 'customers'} />
            </div>
          )}
          {p.reports?.read && (
            <div style={{ display: activeTab === 'reports' ? 'block' : 'none', height: '100%' }}>
              <Reports currentUser={currentUser} initialReportId={selectedReportId} isActive={activeTab === 'reports'} />
            </div>
          )}
          {p.reports?.read && (
            <div style={{ display: activeTab === 'accounting' ? 'block' : 'none', height: '100%' }}>
              <CostReport currentUser={currentUser} isActive={activeTab === 'accounting'} />
            </div>
          )}
          {(p.containerDashboard?.read || p.shipmentOrders?.read || p.purchaseOrders?.read || p.containerList?.read || p.shippers?.read || p.comingProducts?.read || p.comingContainer?.read || p.orderBatches?.read) && (
            <div style={{ display: activeTab === 'containers' ? 'block' : 'none', height: '100%' }}>
              <Containers currentUser={currentUser} isActive={activeTab === 'containers'} externalShipmentId={selectedShipmentId} onClearExternalShipment={() => setSelectedShipmentId(null)} />
            </div>
          )}
          {p.settings?.read && (
            <div style={{ display: activeTab === 'settings' ? 'block' : 'none', height: '100%' }}>
              <Settings currentUser={currentUser} isActive={activeTab === 'settings'} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default App;
