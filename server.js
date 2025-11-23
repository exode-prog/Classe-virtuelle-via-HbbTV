//Les importations
const express = require('express');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');
const bodyParser = require('body-parser');
const bcrypt = require('bcrypt');
const https = require('https')
const fs = require('fs')
const path = require('path')
const SECRET_KEY = 'passer123!';
const app = express();

//gestion des fichiers
const multer = require('multer');
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const sessionId = req.params.sessionId;
    if (!sessionId) return cb(new Error('Session ID manquant'));
    const dir = path.join(__dirname, 'uploads', `session_${sessionId}`);
    fs.mkdir(dir, { recursive: true }, err => cb(err, dir));
  },
  filename: (req, file, cb) => {
    cb(null, file.originalname);  // Attention aux doublons en production!
  }
});

const upload = multer({ storage });

const studentInfoCache = new Map();

// Charger les certificats HTTPS
const options = {
    key: fs.readFileSync(path.join(__dirname, 'mes_certificats', 'localhost-key.pem')),
    cert: fs.readFileSync(path.join(__dirname, 'mes_certificats', 'localhost.pem'))
};

// Créer le serveur HTTPS avec Express
const server = https.createServer(options, app);
const io = socketIo(server, {
  cors: { origin: '*' }
});

app.use(cors());
app.use(bodyParser.json());

const pool = new Pool({
  user: 'postgres',
  host: '192.168.1.39',
  database: 'hbbtv',
  password: 'passer',
  port: 5432,
});

// -- Déclarations globales --
const tvSockets = new Map();               // tokenQR => socket TV
const sessionClients = new Map();          // tokenQR => Set() sockets étudiants + prof
const sessionRooms = new Map();            // sessionId => Set() sockets pour WebRTC
const questionsBySession = new Map();      // tokenQR => Array questions sourdines
const raisedHandsMap = new Map();          // tokenQR => Map(userId => user)
const currentSpeaker = new Map();          // tokenQR => { type: 'teacher'|'student', studentId, socketId }

// Middleware auth JWT pour Express
function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).json({ error: 'Token manquant' });

  const token = authHeader.split(' ')[1];
  jwt.verify(token, SECRET_KEY, (err, user) => {
    if (err) return res.status(403).json({ error: 'Token invalide ou expiré' });
    req.user = user;
    next();
  });
}

// Alias pour compatibilité
const authenticateToken = authMiddleware;

/*io.on('connection', socket => {
  console.log('[SERVER] Socket connecté:', socket.id);

  // Stockage userId côté socket pour identification
  socket.on('auth_user', data => {
    if (data && data.user && data.user.id) {
      socket.userId = data.user.id;
      socket.userData = data.user;
      console.log(`[SERVER] Socket ${socket.id} authentifié avec userId ${socket.userId}`);
    }
  });
*/


// 3. CORRECTION MAJEURE : Gestion des événements Socket.IO améliorée
io.on('connection', socket => {
  console.log('[SERVER] Socket connecté:', socket.id);

  // Stockage userId côté socket pour identification
  socket.on('auth_user', data => {
    if (data && data.user && data.user.id) {
      socket.userId = data.user.id;
      socket.userData = data.user;
      console.log(`[SERVER] Socket ${socket.id} authentifié avec userId ${socket.userId}`);
    }
  });


  // Gestion des sessions WebRTC
  socket.on('joinSession', (data) => {
    const { sessionId, role } = data;
    socket.join(sessionId);
    socket.sessionId = sessionId;
    socket.role = role;
    
    if (!sessionRooms.has(sessionId)) {
      sessionRooms.set(sessionId, new Set());
    }
    sessionRooms.get(sessionId).add(socket);
    
    console.log(`[SERVER] ${role} ${socket.id} rejoint session ${sessionId}`);
  });

  // Enregistrement du socket TV par tokenQR
  socket.on('register_session', tokenQR => {
    tvSockets.set(tokenQR, socket);
    console.log(`[SERVER] TV enregistrée pour session ${tokenQR}`);
  });

  // Rejoindre une session (étudiant ou prof)
  socket.on('join_session', tokenQR => {
    if (!sessionClients.has(tokenQR)) sessionClients.set(tokenQR, new Set());
    sessionClients.get(tokenQR).add(socket);
    socket.sessionToken = tokenQR;
    console.log(`[SERVER] Socket ${socket.id} rejoint session ${tokenQR} (clients: ${sessionClients.get(tokenQR).size})`);
  });








// Notification login depuis téléphone
socket.on('user_logged_in_from_phone', (data) => {
  console.log('[SOCKET] Login utilisateur depuis téléphone:', data);

  // Émettre à toutes les TV de cette session pour synchronisation
  io.emit('user_logged_in', {
    user: data.user,
    tokenQR: data.tokenQR,
    timestamp: data.timestamp,
    source: 'phone'
  });

  console.log('[SOCKET] Synchronisation TV envoyée pour login phone');
});



// CORRECTION PRINCIPALE : Gestion user_logged_in améliorée
socket.on('user_logged_in', (data) => {
  console.log('[SERVER] Événement user_logged_in reçu:', data);
  
  if (!data || !data.tokenQR) {
    console.log('[SERVER] Données user_logged_in invalides');
    return;
  }
  
  const tokenQR = data.tokenQR;
  
  // 1. DIFFUSION VERS TV SPÉCIFIQUE (PRIORITÉ)
  const tvSocket = tvSockets.get(tokenQR);
  if (tvSocket && tvSocket.id !== socket.id) {
    console.log('[SERVER] 📺 Envoi user_logged_in vers TV:', tvSocket.id);
    
    // CORRECTION : Envoyer les bonnes données à la TV
    tvSocket.emit('user_logged_in', {
      id: data.id,
      prenom: data.prenom,
      nom: data.nom,
      role: data.role,
      email: data.email,
      tokenQR: tokenQR,
      timestamp: data.timestamp || new Date().toISOString(),
      source: data.source || 'phone'
    });
    
    console.log('[SERVER] ✅ TV notifiée du login utilisateur');
  } else {
    console.log('[SERVER] ⚠️ Aucune TV trouvée pour tokenQR:', tokenQR);
    console.log('[SERVER] TVs disponibles:', Array.from(tvSockets.keys()));
  }
  
  // 2. Diffusion vers tous les clients de la session
  const clients = sessionClients.get(tokenQR);
  if (clients) {
    clients.forEach(clientSocket => {
      if (clientSocket.id !== socket.id) {
        clientSocket.emit('user_logged_in', data);
      }
    });
    console.log(`[SERVER] user_logged_in diffusé à ${clients.size} clients`);
  }
  


/*
// CORRECTION PRINCIPALE : Gestion user_logged_in avec redirection TV
  socket.on('user_logged_in', (data) => {
    console.log('[SERVER] Événement user_logged_in reçu:', data);
    
    if (!data || !data.tokenQR) {
      console.log('[SERVER] Données user_logged_in invalides');
      return;
    }
    
    const tokenQR = data.tokenQR;
    
    // 1. VÉRIFICATION ET REDIRECTION TV SPÉCIFIQUE
    const tvSocket = tvSockets.get(tokenQR);
    if (tvSocket && tvSocket.id !== socket.id) {
      console.log('[SERVER] 📺 TV trouvée, vérification utilisateur...');
      
      // CORRECTION CRITIQUE : Vérifier si c'est le bon utilisateur pour cette TV
      if (tvSocket.userData && tvSocket.userData.id === data.id) {
        console.log('[SERVER] ✅ Utilisateur correspond à la TV, redirection dashboard...');
        
        // Rediriger la TV vers le dashboard
        const dashboardUrl = `tv-dashboard.html?token=${encodeURIComponent(tokenQR)}&user=${encodeURIComponent(JSON.stringify(data))}`;
        
        tvSocket.emit('redirect_to_dashboard', {
          url: dashboardUrl,
          user: data,
          tokenQR: tokenQR,
          timestamp: new Date().toISOString()
        });
        
        console.log('[SERVER] 📺 Redirection TV envoyée:', dashboardUrl);


*/

  // 3. NOUVEAU : Confirmer réception au socket émetteur
  socket.emit('user_logged_in_acknowledged', {
    userId: data.id,
    tokenQR: data.tokenQR,
    timestamp: new Date().toISOString(),
    tvNotified: !!tvSocket
  });
  
  console.log('[SERVER] Confirmation user_logged_in envoyée à émetteur');
});



// AJOUTER cette gestion pour la confirmation TV :
socket.on('tv_login_acknowledged', (data) => {
  console.log('[SERVER] TV a accusé réception du login:', data);
  
  // Relayer la confirmation au téléphone
  const clients = sessionClients.get(data.tokenQR);
  if (clients) {
    clients.forEach(clientSocket => {
      if (clientSocket.userId === data.userId) {
        clientSocket.emit('tv_login_acknowledged', data);
        console.log('[SERVER] Confirmation TV relayée au téléphone');
      }
    });
  }
});


// AJOUTER : Enregistrement TV amélioré
socket.on('register_session', tokenQR => {
  tvSockets.set(tokenQR, socket);
  socket.tokenQR = tokenQR; // Marquer le socket
  console.log(`[SERVER] 📺 TV enregistrée pour session ${tokenQR}, Socket ID: ${socket.id}`);
  
  // Confirmer l'enregistrement
  socket.emit('tv_registered', {
    tokenQR: tokenQR,
    socketId: socket.id,
    timestamp: new Date().toISOString()
  });
});

/*
// AJOUTER : Gestion spéciale TV QR Display
socket.on('register_tv_display', (data) => {
  console.log('[SERVER] 📺 TV QR Display enregistrée:', data);

  if (data.tokenQR) {
    // S'assurer que la TV est bien enregistrée
    tvSockets.set(data.tokenQR, socket);
    socket.tokenQR = data.tokenQR;
    socket.tvType = 'qr_display';

    console.log(`[SERVER] ✅ TV QR Display confirmée pour ${data.tokenQR}`);
  }
});
*/

// CORRECTION : Enregistrement TV display amélioré
  socket.on('register_tv_display', (data) => {
    console.log('[SERVER] 📺 Enregistrement TV Display:', data);

    if (data.tokenQR) {
      // S'assurer que la TV est bien enregistrée
      tvSockets.set(data.tokenQR, socket);
      socket.tokenQR = data.tokenQR;
      socket.tvType = 'qr_display';
      socket.userData = data.user; // Stocker les données utilisateur

      console.log(`[SERVER] ✅ TV Display confirmée pour ${data.tokenQR}, utilisateur: ${data.user?.prenom} ${data.user?.nom}`);
      
      // Confirmer l'enregistrement
      socket.emit('tv_registered', {
        tokenQR: data.tokenQR,
        socketId: socket.id,
        timestamp: new Date().toISOString()
      });
    }
  });




  // Notification spécifique pour la TV
  socket.on('tv_user_login_notification', (data) => {
    console.log('[SOCKET] Notification login TV:', data);

    // Émettre spécifiquement aux écrans TV
    socket.broadcast.emit('user_logged_in', {
      user: data.user,
      tokenQR: data.tokenQR,
      action: data.action,
      source: 'phone_to_tv'
    });
  });








  // ==========================================
  // ÉVÉNEMENTS WEBRTC HARMONISÉS - CORRIGÉS
  // ==========================================

  // --- 1. DIFFUSION ENSEIGNANT → ÉTUDIANTS ---
  
  // Enseignant démarre diffusion (offer broadcast vers tous les étudiants)
  socket.on('teacher-broadcast-offer', data => {
    const { sessionId, tokenQR, offer } = data;
    console.log('[SERVER] Enseignant démarre diffusion pour session:', sessionId);
    
    // Diffuser à tous les étudiants de la session
    if (sessionId && sessionRooms.has(sessionId)) {
      sessionRooms.get(sessionId).forEach(s => {
        if (s !== socket && s.role === 'student') {
          s.emit('teacher-broadcast-offer', { offer, tokenQR });
          console.log('[SERVER] Offre broadcast envoyée à étudiant:', s.id);
        }
      });
    }
    
    // Également diffuser via l'ancien système tokenQR
    const clients = sessionClients.get(tokenQR);
    if (clients) {
      clients.forEach(s => {
        if (s !== socket) {
          s.emit('teacher-broadcast-offer', { offer, tokenQR });
        }
      });
    }
  });

  // Réponse étudiant au broadcast enseignant
  socket.on('student-broadcast-answer', data => {
    const { sessionId, tokenQR, answer, studentId } = data;
    console.log('[SERVER] Réponse étudiant au broadcast:', studentId);
    console.log('[WEBRTC] Answer reçu de la TV mirror');
    console.log('[WEBRTC] Session:', data.sessionId);
    console.log('[WEBRTC] From:', data.from);
    
    if (data.from === 'tv_mirror') {
      // Renvoyer à l'enseignant
      socket.broadcast.emit('answer', data);
      console.log('[WEBRTC] Answer TV renvoyé à l\'enseignant');
    }
    
    // Envoyer à l'enseignant via sessionId
    if (sessionId && sessionRooms.has(sessionId)) {
      sessionRooms.get(sessionId).forEach(s => {
        if (s !== socket && s.role === 'teacher') {
          s.emit('student-broadcast-answer', { answer, studentId, sessionId });
          console.log('[SERVER] Réponse broadcast envoyée à enseignant:', s.id);
        }
      });
    }
    
    // Également via l'ancien système
    const clients = sessionClients.get(tokenQR);
    if (clients) {
      clients.forEach(s => {
        if (s.userId !== parseInt(studentId)) {
          s.emit('student-broadcast-answer', { answer, studentId, sessionId });
        }
      });
    }
  });

  // --- 2. PRISE DE PAROLE ÉTUDIANT → ENSEIGNANT ---

  // Étudiant demande la parole (stream vers enseignant)
  socket.on('student-stream-offer', data => {
    const { sessionId, tokenQR, offer, studentId } = data;
    console.log('[SERVER] Étudiant demande parole:', studentId);
    
    // Envoyer à l'enseignant
    if (sessionId && sessionRooms.has(sessionId)) {
      sessionRooms.get(sessionId).forEach(s => {
        if (s !== socket && s.role === 'teacher') {
          s.emit('student-stream-offer', { offer, studentId, sessionId });
          console.log('[SERVER] Offre stream étudiant envoyée à enseignant:', s.id);
        }
      });
    }
    
    // Envoyer à la TV dashboard
    const tvSocket = tvSockets.get(tokenQR);
    if (tvSocket) {
      tvSocket.emit('webrtc-offer', { offer, studentId, tokenQR });
    }
    
    // Ancien système
    const clients = sessionClients.get(tokenQR);
    if (clients) {
      clients.forEach(s => {
        if (s.userId !== parseInt(studentId)) {
          s.emit('student-stream-offer', { offer, studentId, sessionId });
        }
      });
    }
  });

  // Réponse enseignant au stream étudiant
  socket.on('teacher-stream-answer', data => {
    const { sessionId, tokenQR, answer, studentId } = data;
    console.log('[SERVER] Enseignant répond au stream étudiant:', studentId);
    
    // Envoyer à l'étudiant spécifique
    if (sessionId && sessionRooms.has(sessionId)) {
      sessionRooms.get(sessionId).forEach(s => {
        if (s.userId === parseInt(studentId)) {
          s.emit('teacher-stream-answer', { answer, tokenQR });
          console.log('[SERVER] Réponse stream envoyée à étudiant:', s.id);
        }
      });
    }
    
    // Ancien système
    const clients = sessionClients.get(tokenQR);
    if (clients) {
      const studentSocket = [...clients].find(s => s.userId === parseInt(studentId));
      if (studentSocket) {
        studentSocket.emit('teacher-stream-answer', { answer, tokenQR });
      }
    }
  });

  // --- 3. CANDIDATS ICE UNIFIÉS ---

  // Candidats ICE de l'enseignant
  socket.on('teacher-ice-candidate', data => {
    const { sessionId, tokenQR, candidate, type, target, studentId } = data;
    console.log('[SERVER] ICE Candidat enseignant:', type, target || 'all');
    
    if (type === 'broadcast') {
      // Diffusion vers tous les étudiants
      if (sessionId && sessionRooms.has(sessionId)) {
        sessionRooms.get(sessionId).forEach(s => {
          if (s !== socket && s.role === 'student') {
            s.emit('teacher-ice-candidate', { candidate, tokenQR, type: 'broadcast' });
          }
        });
      }
      
      // Ancien système
      const clients = sessionClients.get(tokenQR);
      if (clients) {
        clients.forEach(s => {
          if (s !== socket) {
            s.emit('teacher-ice-candidate', { candidate, tokenQR, type: 'broadcast' });
          }
        });
      }
    } else if (type === 'stream' && (target || studentId)) {
      // Stream vers étudiant spécifique
      const targetStudentId = target || studentId;
      
      if (sessionId && sessionRooms.has(sessionId)) {
        sessionRooms.get(sessionId).forEach(s => {
          if (s.userId === parseInt(targetStudentId)) {
            s.emit('teacher-ice-candidate', { candidate, tokenQR, type: 'stream' });
          }
        });
      }
      
      // Ancien système
      const clients = sessionClients.get(tokenQR);
      if (clients) {
        const studentSocket = [...clients].find(s => s.userId === parseInt(targetStudentId));
        if (studentSocket) {
          studentSocket.emit('teacher-ice-candidate', { candidate, tokenQR, type: 'stream' });
        }
      }
    }
  });

  // Candidats ICE des étudiants
  socket.on('student-ice-candidate', data => {
    const { sessionId, tokenQR, candidate, studentId, type } = data;
    console.log('[SERVER] ICE Candidat étudiant:', studentId, type);
    
    if (type === 'broadcast') {
      // Réponse broadcast vers enseignant
      if (sessionId && sessionRooms.has(sessionId)) {
        sessionRooms.get(sessionId).forEach(s => {
          if (s !== socket && s.role === 'teacher') {
            s.emit('student-ice-candidate', { 
              candidate, 
              tokenQR, 
              sessionId,
              studentId, 
              type: 'broadcast'
            });
          }
        });
      }
      
      // Ancien système
      const clients = sessionClients.get(tokenQR);
      if (clients) {
        clients.forEach(s => {
          if (s.userId !== parseInt(studentId)) {
            s.emit('student-ice-candidate', { 
              candidate, 
              tokenQR, 
              sessionId,
              studentId, 
              type: 'broadcast'
            });
          }
        });
      }
    } else if (type === 'stream') {
      // Stream vers enseignant
      if (sessionId && sessionRooms.has(sessionId)) {
        sessionRooms.get(sessionId).forEach(s => {
          if (s !== socket && s.role === 'teacher') {
            s.emit('student-ice-candidate', { 
              candidate, 
              tokenQR, 
              sessionId,
              studentId, 
              type: 'stream' 
            });
          }
        });
      }
      
      // Stream vers TV dashboard
      const tvSocket = tvSockets.get(tokenQR);
      if (tvSocket) {
        tvSocket.emit('webrtc-ice-candidate', { candidate, studentId });
      }
      
      // Ancien système
      const clients = sessionClients.get(tokenQR);
      if (clients) {
        clients.forEach(s => {
          if (s.userId !== parseInt(studentId)) {
            s.emit('student-ice-candidate', { 
              candidate, 
              tokenQR, 
              sessionId,
              studentId, 
              type: 'stream' 
            });
          }
        });
      }
    }
  });

  // --- 4. GESTION D'ÉTAT ---

  // Enseignant stoppe sa diffusion
  socket.on('teacher-stop-broadcast', data => {
    const { sessionId, tokenQR } = data;
    console.log('[SERVER] Enseignant stoppe diffusion:', sessionId);
    
    if (sessionId && sessionRooms.has(sessionId)) {
      sessionRooms.get(sessionId).forEach(s => {
        if (s !== socket) {
          s.emit('teacher-stop-broadcast', { tokenQR });
        }
      });
    }
    
    const clients = sessionClients.get(tokenQR);
    if (clients) {
      clients.forEach(s => {
        if (s !== socket) {
          s.emit('teacher-stop-broadcast', { tokenQR });
        }
      });
    }
  });

  // ==========================================
  // ÉVÉNEMENTS CHAT ET INTERACTIONS
  // ==========================================

  // Gestion chat message relayé à toute la session
  socket.on('chat_message', data => {
    const clients = sessionClients.get(data.tokenQR);
    if (clients) {
      clients.forEach(s => {
        s.emit('chat_message', {
          user: data.user,
          message: data.message,
          handRaised: data.handRaised || false,
          timestamp: new Date()
        });
      });
    }
  });

  // Gestion mains levées : ajout
  socket.on('student_raise_hand', data => {
    try {
      if (!data || !data.tokenQR || !data.user || !data.user.id) return;
      const tokenQR = data.tokenQR;
      if (!raisedHandsMap.has(tokenQR)) raisedHandsMap.set(tokenQR, new Map());
      const sessionRaisedHands = raisedHandsMap.get(tokenQR);
      const uid = String(data.user.id);
      if (!sessionRaisedHands.has(uid)) {
        sessionRaisedHands.set(uid, data.user);
        const clients = sessionClients.get(tokenQR);
        if (clients) {
          const uniqueClients = new Set(clients); // élimine doublons
          uniqueClients.forEach(s => {
            s.emit('chat_message', {
              user: {}, // vide pour ne pas afficher "Système"
              message: `${data.user.prenom || ''} ${data.user.nom || ''} a levé la main.`,
              handRaised: true,
              specialHandRaise: uid,
              timestamp: new Date()
            });
            s.emit('student_raise_hand', { user: data.user });
          });
        }
      }
    } catch (err) {
      console.error('[SERVER] Erreur student_raise_hand', err, data);
    }
  });

  // Gestion mains levées : suppression
  socket.on('student_lower_hand', data => {
    try {
      if (!data || !data.tokenQR || !data.user || !data.user.id) return;
      const tokenQR = data.tokenQR;
      if (!raisedHandsMap.has(tokenQR)) return;
      const sessionRaisedHands = raisedHandsMap.get(tokenQR);
      const uid = String(data.user.id);
      if (sessionRaisedHands.has(uid)) {
        sessionRaisedHands.delete(uid);
        const clients = sessionClients.get(tokenQR);
        if (clients) {
          clients.forEach(s => {
            s.emit('remove_hand_raise_message', { userId: uid });
            s.emit('student_lower_hand', { user: data.user });
          });
        }
      }
    } catch (err) {
      console.error('[SERVER] Erreur student_lower_hand', err, data);
    }
  });

  // Questions sourdines stock + relai
  socket.on('student_question', data => {
    try {
      if (!data || !data.tokenQR || !data.user) return;
      if (!questionsBySession.has(data.tokenQR)) questionsBySession.set(data.tokenQR, []);
      const questions = questionsBySession.get(data.tokenQR);
      questions.push({ user: data.user, message: data.message, timestamp: new Date() });
      if (questions.length > 100) questions.splice(0, questions.length - 100);
      const clients = sessionClients.get(data.tokenQR);
      if (clients) {
        clients.forEach(s => {
          s.emit('student_question', { user: data.user, message: data.message });
          s.emit('marquee_questions', questions);
        });
      }
    } catch (err) {
      console.error('[SERVER] Erreur student_question', err, data);
    }
  });

  // Nettoyage questions sourdines
  socket.on('clear_questions', tokenQR => {
    if (questionsBySession.has(tokenQR)) {
      questionsBySession.delete(tokenQR);
      const clients = sessionClients.get(tokenQR);
      if (clients) clients.forEach(s => s.emit('marquee_questions', []));
    }
  });

  // Gestion prise de parole WebRTC
  socket.on('give_hand_to_student', async data => {
    const { tokenQR, studentId } = data;
    if (!tokenQR || !studentId) return;

    currentSpeaker.set(tokenQR, { type: 'student', studentId, socketId: socket.id });

    // Vérifie ou crée la map interne pour ce tokenQR
    if (!studentInfoCache.has(tokenQR)) {
      studentInfoCache.set(tokenQR, new Map());
    }
    const cacheForSession = studentInfoCache.get(tokenQR);

    let prenom = '';
    let nom = '';

    if (cacheForSession.has(studentId)) {
      // Récupération dans cache
      const userInfo = cacheForSession.get(studentId);
      prenom = userInfo.prenom;
      nom = userInfo.nom;
    } else {
      // Recherche en base si absent du cache
      try {
        const result = await pool.query('SELECT prenom, nom FROM users WHERE id=$1', [studentId]);
        if (result.rowCount > 0) {
          prenom = result.rows[0].prenom || '';
          nom = result.rows[0].nom || '';
        } else {
          prenom = 'Étudiant';
          nom = '';
        }
      } catch (e) {
        console.error('[SERVER] Erreur récupération étudiant pour give_hand_to_student', e);
        prenom = 'Étudiant';
        nom = '';
      }
      // Stockage dans cache
      cacheForSession.set(studentId, { prenom, nom });
    }

    const clients = sessionClients.get(tokenQR);
    if (clients) {
      const uniqueClients = new Set(clients); // évite doublons
      uniqueClients.forEach(s => {
        s.emit('student_speech_started', { studentId });
        s.emit('chat_message', {
          user: {},
          message: `Le professeur a donné la parole à ${prenom} ${nom}`.trim()
        });
      });
    }
  });

  // Retirer la parole
  socket.on('remove_hand_to_student', data => {
    const { tokenQR, studentId } = data;
    if (!tokenQR || !studentId) return;

    const clients = sessionClients.get(tokenQR);
    if (clients) {
      clients.forEach(s => {
        s.emit('remove_hand_to_student', { studentId });
      });
    }
  });

  // Étudiant stoppe diffusion webcam, parole revient au prof
  socket.on('student_stop_speech', data => {
    const { tokenQR, studentId } = data;
    currentSpeaker.set(tokenQR, { type: 'teacher' });

    const clients = sessionClients.get(tokenQR);
    if (clients) {
      clients.forEach(s => {
        s.emit('teacher_speech_resumed');
        s.emit('student-stop-stream', { studentId, tokenQR });
        s.emit('chat_message', { user: { prenom: 'Système' }, message: 'Le professeur a repris la parole.' });
      });
    }
    
    // Nettoyer TV
    const tvSocket = tvSockets.get(tokenQR);
    if (tvSocket) {
      tvSocket.emit('student-stop-stream', { studentId });
    }
  });





  // ==========================================
  // ANCIENS ÉVÉNEMENTS WEBRTC (compatibilité)
  // ==========================================
  
  // Test de communication
  socket.on('testMessage', (data) => {
    console.log('[SERVER] Test message reçu de:', socket.id, data);
    
    if (data.sessionId && sessionRooms.has(data.sessionId)) {
      sessionRooms.get(data.sessionId).forEach(s => {
        if (s !== socket) {
          s.emit('testMessage', data);
        }
      });
    }
    
    // Diffuser aussi dans l'ancien système
    socket.broadcast.emit('testMessage', data);
    console.log('[SERVER] Message diffusé');
  });

  // Gestion WebRTC : offre enseignant -> TV mirror
  socket.on('offer', (data) => {
    console.log('[WEBRTC] Offer reçu de l\'enseignant');
    console.log('[WEBRTC] Session:', data.sessionId);
    console.log('[WEBRTC] Type:', data.type);
    console.log('[WEBRTC] SDP length:', data.sdp ? data.sdp.length : 0);
    
    // Diffuser aux TV mirrors
    socket.broadcast.emit('webrtc-offer', {
      offer: data,
      sessionId: data.sessionId,
      timestamp: new Date().toISOString()
    });
    
    console.log('[WEBRTC] Offer diffusé aux TV mirrors');
  });

  // Gestion WebRTC : réponse TV -> enseignant
  socket.on('broadcastAnswer', (data) => {
    console.log('[WEBRTC] Answer reçu de la TV mirror');
    console.log('[WEBRTC] Session:', data.sessionId);
    console.log('[WEBRTC] From:', data.from);
    
    if (data.from === 'tv_mirror') {
      // Renvoyer à l'enseignant
      socket.broadcast.emit('answer', data);
      console.log('[WEBRTC] Answer TV renvoyé à l\'enseignant');
    }
  });

  // Logs ICE candidates
  socket.on('broadcastIceCandidate', (data) => {
    console.log('[WEBRTC] ICE candidate reçu');
    console.log('[WEBRTC] From:', data.from);
    console.log('[WEBRTC] Session:', data.sessionId);
    
    // Diffuser aux autres participants
    socket.broadcast.emit('webrtc-ice-candidate', data);
    console.log('[WEBRTC] ICE candidate diffusé');
  });

  // Signalisation WebRTC : relais offre SDP étudiant → dashboard TV
  socket.on('webrtc-offer', data => {
    const { tokenQR, offer, studentId } = data;
    const tvSocket = tvSockets.get(tokenQR);

    if (tvSocket) tvSocket.emit('webrtc-offer', { offer, studentId });
  });

  // Signalisation WebRTC : relais réponse SDP dashboard → étudiant
  socket.on('webrtc-answer', data => {
    const { tokenQR, answer, studentId } = data;
    const clients = sessionClients.get(tokenQR);
    if (!clients) return;

    const studentSocket = [...clients].find(s => s.userId === studentId);
    if (studentSocket) studentSocket.emit('webrtc-answer', { answer });
  });

  // Signalisation WebRTC : relais ICE candidates (étudiant <=> dashboard)
  socket.on('webrtc-ice-candidate', data => {
    const { tokenQR, candidate, target, studentId } = data;
    const clients = sessionClients.get(tokenQR);
    const tvSocket = tvSockets.get(tokenQR);
    if (!clients) return;

    if (target === 'student') {
      const studentSocket = [...clients].find(s => s.userId === studentId);
      if (studentSocket) studentSocket.emit('webrtc-ice-candidate', { candidate });
    } else if (target === 'dashboard') {
      if (tvSocket) tvSocket.emit('webrtc-ice-candidate', { candidate });
    }
  });

  // --- 5. ÉVÉNEMENTS DE DEBUG ---
  socket.on('webrtc-connection-state', data => {
    const { tokenQR, state, type, studentId } = data;
    console.log(`[SERVER] WebRTC ${type} connection state:`, state, studentId || 'teacher');
    
    // Optionnel : relayer l'état aux autres clients pour debug
    const clients = sessionClients.get(tokenQR);
    if (clients) {
      clients.forEach(s => {
        if (s !== socket) {
          s.emit('webrtc-connection-state', data);
        }
      });
    }
  });



// CORRECTION : Nettoyage amélioré à la déconnexion
socket.on('disconnect', (reason) => {
  console.log('[SERVER] Socket déconnecté:', socket.id, 'Raison:', reason);
  
  // Si c'est une déconnexion utilisateur, notifier les TV
  if (socket.userData) {
    io.emit('user_connection_lost', {
      userId: socket.userData.id,
      reason: reason,
      timestamp: new Date().toISOString()
    });
  }
  
  // Nettoyer sessionRooms
  if (socket.sessionId && sessionRooms.has(socket.sessionId)) {
    sessionRooms.get(socket.sessionId).delete(socket);
    if (sessionRooms.get(socket.sessionId).size === 0) {
      sessionRooms.delete(socket.sessionId);
    }
  }
  
  // Nettoyer sessionClients
  if (socket.sessionToken && sessionClients.has(socket.sessionToken)) {
    sessionClients.get(socket.sessionToken).delete(socket);
    if (sessionClients.get(socket.sessionToken).size === 0) {
      sessionClients.delete(socket.sessionToken);
    }
  }
  
  // CORRECTION : Nettoyer tvSockets avec vérification
  if (socket.tokenQR && tvSockets.has(socket.tokenQR)) {
    if (tvSockets.get(socket.tokenQR) === socket) {
      tvSockets.delete(socket.tokenQR);
      console.log(`[SERVER] 🗑️ TV supprimée pour token: ${socket.tokenQR}`);
    }
  }
  
  // Alternative : nettoyer par comparaison de socket
  tvSockets.forEach((sock, token) => {
    if (sock === socket) {
      tvSockets.delete(token);
      console.log(`[SERVER] 🗑️ TV supprimée pour token: ${token}`);
    }
  });
});
});







// --- Routes Express (auth etc., restent inchangées) ---

// Création utilisateur (admin uniquement)
app.post('/admin/register', authMiddleware, async (req, res) => {
  if(req.user.role !== 'admin') return res.status(403).json({ error: 'Accès réservé à l\'admin' });
  const { nom, prenom, email, motDePasse, role } = req.body;
  if(!nom || !prenom || !email || !motDePasse || !role) return res.status(400).json({ error: 'Tous les champs sont requis' });
  if(!['admin','enseignant','etudiant'].includes(role)) return res.status(400).json({ error: 'Rôle invalide' });
  try {
    const hash = await bcrypt.hash(motDePasse, 10);
    const result = await pool.query(
      'INSERT INTO users (nom, prenom, email, mot_de_passe_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING id, nom, prenom, email, role',
      [nom, prenom, email, hash, role]
    );
    res.json({ message: 'Utilisateur créé', user: result.rows[0] });
  } catch(e) {
    if(e.code === '23505') res.status(409).json({ error: 'Email déjà utilisé' });
    else {
      console.error(e);
      res.status(500).json({ error: 'Erreur serveur création utilisateur' });
    }
  }
});

//Creation cours
app.post('/courses', authMiddleware, async (req, res) => {
  if (!['enseignant','admin'].includes(req.user.role)) return res.status(403).json({ error: 'Accès interdit' });
  const { titre, date_debut, date_fin, enseignantId } = req.body;
  let enseignant = req.user.id;
  if(req.user.role === 'admin' && enseignantId) enseignant = enseignantId;
  try {
    const courseRes = await pool.query(
      'INSERT INTO courses (titre, enseignant_id, date_debut, date_fin) VALUES ($1, $2, $3, $4) RETURNING *',
      [titre, enseignant, date_debut || null, date_fin || null]
    );
    res.json({ message: 'Cours créé', course: courseRes.rows[0] });
  } catch(e) {
    console.error(e);
    res.status(500).json({ error: 'Erreur création cours' });
  }
});

// Liste des cours (enseignant / admin)
app.get('/courses', authMiddleware, async (req, res) => {
  try {
    if(req.user.role === 'enseignant') {
      const courses = await pool.query('SELECT * FROM courses WHERE enseignant_id = $1', [req.user.id]);
      return res.json({ courses: courses.rows });
    }
    if(req.user.role === 'admin') {
      const courses = await pool.query('SELECT c.*, u.nom AS nom_enseignant, u.prenom AS prenom_enseignant FROM courses c JOIN users u ON c.enseignant_id = u.id');
      return res.json({ courses: courses.rows });
    }
    res.status(403).json({ error: 'Accès interdit' });
  } catch(e){
    console.error(e);
    res.status(500).json({ error: 'Erreur serveur récupération cours' });
  }
});

// Authentification générale
app.post('/login', async (req, res) => {
  const { email, motDePasse } = req.body;
  if (!email || !motDePasse) return res.status(400).json({ error: 'Email et mot de passe requis' });
  try {
    const userRes = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
    if (userRes.rowCount === 0) return res.status(401).json({ error: 'Utilisateur non trouvé' });

    const user = userRes.rows[0];
    const valid = await bcrypt.compare(motDePasse, user.mot_de_passe_hash);
    if (!valid) return res.status(403).json({ error: 'Mot de passe incorrect' });

    const tokenPayload = { id: user.id, role: user.role, nom: user.nom, prenom: user.prenom };
    const token = jwt.sign(tokenPayload, SECRET_KEY, { expiresIn: '4h' });

    res.json({ message: 'Connexion réussie', token, user: tokenPayload });
  } catch(e) {
    console.error('Erreur serveur connexion:', e);
    res.status(500).json({ error: 'Erreur serveur connexion' });
  }
});

// Démarrer une session (enseignant)
//
/*
app.post('/start-course', authMiddleware, async (req, res) => {
  if(req.user.role !== 'enseignant') return res.status(403).json({ error: 'Accès réservé aux enseignants' });
  const { courseId } = req.body;
  try {
    const coursRes = await pool.query('SELECT * FROM courses WHERE id = $1 and enseignant_id = $2', [courseId, req.user.id]);
    if(coursRes.rowCount === 0) return res.status(404).json({ error: 'Cours non trouvé' });

    await pool.query("UPDATE sessions SET statut='fermee' WHERE statut='ouverte'");

    const tokenQR = jwt.sign(
      { courseId, enseignantId: req.user.id, iat: Math.floor(Date.now() / 1000) },
      SECRET_KEY,
      { expiresIn: '2h' }
    );

    const sessionRes = await pool.query(
      'INSERT INTO sessions (course_id, token_qr, statut) VALUES ($1, $2, $3) RETURNING *',
      [courseId, tokenQR, 'ouverte']
    );

    res.json({ message: 'Session démarrée', session: sessionRes.rows[0], tokenQR });
  } catch(e) {
    console.error('Erreur serveur démarrage session:', e);
    res.status(500).json({ error: 'Erreur serveur démarrage session' });
  }
});
*/


// CORRECTION ADDITIONNELLE : Empêcher l'expiration automatique des sessions
// Modifier la route de démarrage de session pour créer des tokens avec plus longue durée

app.post('/start-course', authMiddleware, async (req, res) => {
  if (req.user.role !== 'enseignant') {
    return res.status(403).json({ error: 'Accès réservé aux enseignants' });
  }
  
  const { courseId } = req.body;
  
  try {
    const coursRes = await pool.query(
      'SELECT * FROM courses WHERE id = $1 and enseignant_id = $2', 
      [courseId, req.user.id]
    );
    
    if (coursRes.rowCount === 0) {
      return res.status(404).json({ error: 'Cours non trouvé' });
    }

    // Fermer toutes les autres sessions
    await pool.query("UPDATE sessions SET statut='fermee' WHERE statut='ouverte'");

    // CORRECTION : Créer un token avec durée étendue (4 heures au lieu de 2)
    const tokenQR = jwt.sign(
      { 
        courseId, 
        enseignantId: req.user.id, 
        iat: Math.floor(Date.now() / 1000) 
      },
      SECRET_KEY,
      { expiresIn: '4h' }  // Durée étendue
    );

    const sessionRes = await pool.query(
      'INSERT INTO sessions (course_id, token_qr, statut) VALUES ($1, $2, $3) RETURNING *',
      [courseId, tokenQR, 'ouverte']
    );

    console.log('[SERVER] ✅ Nouvelle session créée:', sessionRes.rows[0].id);

    res.json({ 
      message: 'Session démarrée', 
      session: sessionRes.rows[0], 
      tokenQR,
      validity: '4 heures'
    });
    
  } catch (e) {
    console.error('[SERVER] Erreur serveur démarrage session:', e);
    res.status(500).json({ error: 'Erreur serveur démarrage session' });
  }
});




// Récupérer session ouverte actuelle
/*app.get('/current-session', async (req, res) => {
  try {
    const sessionRes = await pool.query("SELECT * FROM sessions WHERE statut='ouverte' ORDER BY date_creation DESC LIMIT 1");
    if(sessionRes.rowCount === 0) {
      return res.json({ active: false, message: 'Pas de cours en ligne' });
    }
    const session = sessionRes.rows[0];
    res.json({ active: true, tokenQR: session.token_qr, sessionId: session.id });
  } catch(e) {
    console.error('Erreur récupération session:', e);
    res.status(500).json({ error: 'Erreur récupération session' });
  }
});*/

// 2. CORRECTION : Amélioration de la route /current-session
app.get('/current-session', async (req, res) => {
  try {
    const sessionRes = await pool.query(`
      SELECT s.*, c.titre as course_title 
      FROM sessions s 
      LEFT JOIN courses c ON s.course_id = c.id 
      WHERE s.statut='ouverte' 
      ORDER BY s.date_creation DESC 
      LIMIT 1
    `);
    
    if (sessionRes.rowCount === 0) {
      return res.json({ active: false, message: 'Pas de cours en ligne' });
    }
    
    const session = sessionRes.rows[0];
    res.json({ 
      active: true, 
      tokenQR: session.token_qr, 
      sessionId: session.id,
      course_title: session.course_title || 'Cours sans titre'
    });
  } catch (e) {
    console.error('Erreur récupération session:', e);
    res.status(500).json({ error: 'Erreur récupération session' });
  }
});


// Étudiant rejoint session via token QR (auth JWT obligatoire)
//
/*
app.post('/join-session', authMiddleware, async (req, res) => {
  const { tokenQR } = req.body;
  if(req.user.role !== 'etudiant') return res.status(403).json({ error: 'Réservé aux étudiants' });
  try {
    const sessionRes = await pool.query("SELECT * FROM sessions WHERE token_qr=$1 AND statut='ouverte'", [tokenQR]);
    if(sessionRes.rowCount === 0) return res.status(404).json({ error: 'Session introuvable' });
    const session = sessionRes.rows[0];

    const alreadyLogged = await pool.query('SELECT * FROM logins WHERE session_id=$1 AND user_id=$2 AND date_logout IS NULL', [session.id, req.user.id]);
    if(alreadyLogged.rowCount === 0) {
      await pool.query('INSERT INTO logins (session_id, user_id) VALUES ($1, $2)', [session.id, req.user.id]);
    }

    const tvSocket = tvSockets.get(tokenQR);
    if(tvSocket) tvSocket.emit('user_logged_in', { nom: req.user.nom, prenom: req.user.prenom });

    res.json({ message: `Bienvenue en classe ${req.user.prenom} ${req.user.nom}` });
  } catch(e) {
    console.error('Erreur connexion session:', e);
    res.status(500).json({ error: 'Erreur serveur connexion session' });
  }
});
*/


// CORRECTION : Route join-session modifiée pour accepter les reconnexions
app.post('/join-session', authMiddleware, async (req, res) => {
  const { tokenQR } = req.body;
  
  if (req.user.role !== 'etudiant') {
    return res.status(403).json({ error: 'Réservé aux étudiants' });
  }
  
  try {
    // Vérifier que la session existe et est ouverte
    const sessionRes = await pool.query(
      "SELECT * FROM sessions WHERE token_qr=$1 AND statut='ouverte'", 
      [tokenQR]
    );
    
    if (sessionRes.rowCount === 0) {
      return res.status(404).json({ error: 'Session introuvable ou fermée' });
    }
    
    const session = sessionRes.rows[0];
    console.log('[SERVER] Étudiant rejoint session:', req.user.prenom, req.user.nom);

    // CORRECTION : Vérifier si déjà connecté, si oui, ne pas créer un nouveau login
    const existingLogin = await pool.query(
      'SELECT * FROM logins WHERE session_id=$1 AND user_id=$2 AND date_logout IS NULL', 
      [session.id, req.user.id]
    );
    
    if (existingLogin.rowCount === 0) {
      // Créer nouveau login seulement si pas déjà connecté
      await pool.query(
        'INSERT INTO logins (session_id, user_id) VALUES ($1, $2)', 
        [session.id, req.user.id]
      );
      console.log('[SERVER] ✅ Nouveau login créé pour étudiant');
    } else {
      console.log('[SERVER] ✅ Étudiant déjà connecté à cette session');
    }

    // Notifier la TV (si disponible)
    const tvSocket = tvSockets.get(tokenQR);
    if (tvSocket) {
      tvSocket.emit('user_logged_in', { 
        nom: req.user.nom, 
        prenom: req.user.prenom,
        id: req.user.id,
        reconnection: existingLogin.rowCount > 0
      });
      console.log('[SERVER] 📺 TV notifiée de la connexion étudiant');
    }

    res.json({ 
      message: `Bienvenue en classe ${req.user.prenom} ${req.user.nom}`,
      reconnection: existingLogin.rowCount > 0,
      sessionId: session.id
    });
    
  } catch (e) {
    console.error('[SERVER] Erreur connexion session:', e);
    res.status(500).json({ error: 'Erreur serveur connexion session' });
  }
});



// Terminer session (enseignant)
app.post('/session/:sessionId/end', authMiddleware, async (req, res) => {
  if(req.user.role !== 'enseignant') return res.status(403).json({ error: 'Interdit' });
  const sessionId = parseInt(req.params.sessionId);
  try {
    const sessRes = await pool.query(`
      SELECT s.*, c.enseignant_id FROM sessions s
      JOIN courses c ON s.course_id = c.id
      WHERE s.id = $1
    `, [sessionId]);

    if(sessRes.rowCount === 0 || sessRes.rows[0].enseignant_id !== req.user.id)
      return res.status(403).json({ error: 'Accès interdit' });

    await pool.query("UPDATE sessions SET statut='fermee' WHERE id = $1", [sessionId]);
    await pool.query("UPDATE logins SET date_logout = NOW() WHERE session_id = $1 AND date_logout IS NULL", [sessionId]);

    const tokenQR = sessRes.rows[0].token_qr;

    if(tvSockets.has(tokenQR)){
      const tvSocket = tvSockets.get(tokenQR);
      tvSocket.emit('session_ended');
      tvSockets.delete(tokenQR);
    }

    if(sessionClients.has(tokenQR)){
      sessionClients.get(tokenQR).forEach(s => s.emit('session_ended'));
      sessionClients.delete(tokenQR);
    }

    if (studentInfoCache.has(tokenQR)) {
      studentInfoCache.delete(tokenQR);
    }

    res.json({ message: 'Session terminée, présences sauvegardées.' });
  } catch(e) {
    console.error('Erreur clôture session:', e);
    res.status(500).json({ error: 'Erreur clôture session' });
  }
});

// Déconnexion étudiant
app.post('/logout', authMiddleware, async (req, res) => {
  const { tokenQR } = req.body;
  try {
    const sessionRes = await pool.query("SELECT * FROM sessions WHERE token_qr=$1 AND statut='ouverte'", [tokenQR]);
    if(sessionRes.rowCount === 0) return res.status(404).json({ error: 'Session non trouvée' });
    const session = sessionRes.rows[0];
    await pool.query("UPDATE logins SET date_logout=NOW() WHERE session_id=$1 AND user_id=$2 AND date_logout IS NULL", [session.id, req.user.id]);
    const tvSocket = tvSockets.get(tokenQR);
    if(tvSocket) tvSocket.emit('user_logged_out', { userId: req.user.id });
    res.json({ message: 'Déconnexion réussie' });
  } catch(e) {
    console.error(e);
    res.status(500).json({ error: 'Erreur déconnexion' });
  }
});

// Quiz routes (activation + création)
app.post('/quiz/toggle', authMiddleware, async(req,res) => {
  if(req.user.role !== 'enseignant') return res.status(403).json({ error: 'Accès interdit' });
  const { sessionId, actif } = req.body;
  if(typeof actif !== "boolean" || !sessionId) return res.status(400).json({error:'Données invalides'});
  try {
    await pool.query('UPDATE quizzes SET active=$1 WHERE session_id=$2', [actif, sessionId]);
    const sessionRes = await pool.query('SELECT token_qr FROM sessions WHERE id=$1', [sessionId]);
    if(sessionRes.rowCount === 0) return res.status(404).json({error:'Session introuvable'});
    const tokenQR = sessionRes.rows[0].token_qr;
    const clients = sessionClients.get(tokenQR);
    if(clients){
      clients.forEach(s => s.emit('quiz_toggle', { actif }));
    }
    res.json({ message: `Quiz ${actif?'activé':'désactivé'}` });
  } catch(e){
    console.error(e);
    res.status(500).json({error:'Erreur activation quiz'});
  }
});

app.post('/quiz/create', authMiddleware, async(req,res) => {
  if(req.user.role !== 'enseignant') return res.status(403).json({ error:'Interdit' });
  const { sessionId, question, reponses, bonne_reponse_id } = req.body;
  if(!sessionId || !question || !reponses || !bonne_reponse_id) return res.status(400).json({ error:'Données manquantes' });
  try {
    const insertRes = await pool.query('INSERT INTO quizzes(session_id, question, reponses, bonne_reponse_id, active) VALUES($1,$2,$3,$4,FALSE) RETURNING *',
                                      [sessionId, question, JSON.stringify(reponses), bonne_reponse_id]);
    res.json({message:'Quiz créé', quiz: insertRes.rows[0]});
  } catch(e) {
    console.error(e);
    res.status(500).json({error:'Erreur création quiz'});
  }
});

app.get('/quiz/active/:tokenQR', async(req,res) => {
  const tokenQR = req.params.tokenQR;
  try {
    const sessionRes = await pool.query('SELECT id FROM sessions WHERE token_qr=$1 AND statut=$2', [tokenQR, 'ouverte']);
    if(sessionRes.rowCount === 0) return res.status(404).json({ error:'Session non trouvée' });
    const sessionId = sessionRes.rows[0].id;
    const quizRes = await pool.query('SELECT id, question, reponses, bonne_reponse_id FROM quizzes WHERE session_id=$1 AND active=TRUE LIMIT 1', [sessionId]);
    if(quizRes.rowCount === 0) return res.json({ active:false });
    res.json({ active:true, quiz: quizRes.rows[0]});
  } catch(e) {
    console.error(e);
    res.status(500).json({error:'Erreur récupération quiz'});
  }
});

// Réponse quiz
app.post('/quiz/answer', authMiddleware, async(req,res) => {
  if(req.user.role !== 'etudiant') return res.status(403).json({error:'Accès interdit'});
  const { quizId, reponseId } = req.body;
  if(!quizId || reponseId === undefined) return res.status(400).json({error:'Données manquantes'});
  try {
    const existRes = await pool.query('SELECT * FROM quiz_reponses_etudiants WHERE quiz_id=$1 AND user_id=$2', [quizId, req.user.id]);
    if(existRes.rowCount > 0) return res.status(409).json({ error:'Quiz déjà répondu' });
    await pool.query('INSERT INTO quiz_reponses_etudiants(quiz_id, user_id, reponse_id) VALUES ($1,$2,$3)', [quizId, req.user.id, reponseId]);
    res.json({ message:'Réponse enregistrée' });
  } catch(e) {
    console.error(e);
    res.status(500).json({ error:'Erreur enregistrement réponse' });
  }
});

// Liste étudiants connectés
app.get('/session/:sessionId/students', authMiddleware, async(req,res) => {
  if(req.user.role !== 'enseignant') return res.status(403).json({error:'Interdit'});
  const sessionId = parseInt(req.params.sessionId);
  try {
    const sessRes = await pool.query('SELECT s.*, c.enseignant_id FROM sessions s JOIN courses c ON s.course_id = c.id WHERE s.id=$1', [sessionId]);
    if(sessRes.rowCount === 0 || sessRes.rows[0].enseignant_id !== req.user.id) return res.status(403).json({ error:'Accès interdit' });

    const studentsRes = await pool.query('SELECT u.id, u.nom, u.prenom, l.date_login FROM logins l JOIN users u ON l.user_id = u.id WHERE l.session_id=$1 AND l.date_logout IS NULL', [sessionId]);
    res.json({ students: studentsRes.rows });
  } catch(e) {
    console.error(e);
    res.status(500).json({error:'Erreur récupération étudiants'});
  }
});

// Résumé de cours
app.post('/session/:sessionId/summary', authMiddleware, async(req,res) => {
  if(req.user.role !== 'enseignant') return res.status(403).json({error:'Interdit'});
  const sessionId = parseInt(req.params.sessionId);
  const { summary } = req.body;
  if(!summary) return res.status(400).json({error:'Résumé manquant'});
  
  try {
    const sessRes = await pool.query('SELECT s.*, c.enseignant_id FROM sessions s JOIN courses c ON s.course_id = c.id WHERE s.id=$1', [sessionId]);
    if(sessRes.rowCount === 0 || sessRes.rows[0].enseignant_id !== req.user.id) return res.status(403).json({ error:'Accès interdit' });

    // Sauvegarder le résumé en base (optionnel)
    await pool.query('UPDATE sessions SET resume = $1 WHERE id = $2', [summary, sessionId]);
    
    res.json({ message: 'Résumé sauvegardé' });
  } catch(e) {
    console.error(e);
    res.status(500).json({error:'Erreur sauvegarde résumé'});
  }
});

// NOUVELLES ROUTES AJOUTÉES

// 1. ROUTE : Notification déconnexion TV
app.post('/notify-tv-logout', (req, res) => {
  const { userId, tokenQR, action } = req.body;
  
  console.log('[SERVER] Notification logout TV:', { userId, tokenQR, action });
  
  // Émettre à toutes les TV de cette session
  io.emit('user_disconnected_from_phone', {
    userId: userId,
    tokenQR: tokenQR,
    timestamp: new Date().toISOString()
  });
  
  res.json({ success: true, message: 'TV notifiée de la déconnexion' });
});

// 2. ROUTE : Ping connexion utilisateur
app.post('/ping-user-connection', authenticateToken, (req, res) => {
  const { userId, tokenQR } = req.body;
  
  console.log('[SERVER] Ping connexion utilisateur:', userId, tokenQR);
  
  // Stocker l'information de connexion active
  if (!global.activeConnections) {
    global.activeConnections = new Map();
  }
  
  global.activeConnections.set(userId, {
    tokenQR: tokenQR,
    lastPing: Date.now(),
    userId: userId
  });
  
  res.json({ 
    success: true, 
    message: 'Ping reçu',
    connectionActive: true
  });
});

// 5. MIDDLEWARE POUR VÉRIFIER LA SYNCHRONISATION TV-PHONE
function checkTvPhoneSync(req, res, next) {
  const tokenQR = req.body.tokenQR || req.query.tokenQR;
  const userId = req.body.userId || req.user?.id;
  
  if (tokenQR && userId) {
    // Vérifier que la connexion est active
    if (global.activeConnections && global.activeConnections.has(userId)) {
      const connection = global.activeConnections.get(userId);
      if (connection.tokenQR === tokenQR) {
        next();
        return;
      }
    }
    
    console.log('[SERVER] Synchronisation TV-Phone manquante:', { userId, tokenQR });
    return res.status(409).json({
      error: 'Synchronisation TV-Phone requise',
      needSync: true
    });
  }
  
  next();
}

// 6. ROUTE POUR VÉRIFIER LE STATUT DE SYNCHRONISATION
app.get('/sync-status/:tokenQR/:userId', (req, res) => {
  const { tokenQR, userId } = req.params;
  
  const isConnected = global.activeConnections && 
                     global.activeConnections.has(userId) &&
                     global.activeConnections.get(userId).tokenQR === tokenQR;
  
  res.json({
    synchronized: isConnected,
    tokenQR: tokenQR,
    userId: userId,
    lastActivity: isConnected ? global.activeConnections.get(userId).lastPing : null
  });
});

function authorizeRole(role) {
  return (req, res, next) => {
    if (!req.user || req.user.role !== role) {
      return res.status(403).json({ error: 'Accès interdit : rôle incorrect' });
    }
    next();
  };
}

async function authorizeSessionAccess(req, res, next) {
  const user = req.user;
  const sessionId = req.params.sessionId;

  try {
    let hasAccess = false;

    // Si admin/enseignant, accès ok par défaut
    if (user.role === 'admin' || user.role === 'enseignant') {
      hasAccess = true;
    } else if (user.role === 'etudiant') {
      // Vérifier si étudiant est inscrit à la session
      const result = await pool.query(
        'SELECT 1 FROM logins l WHERE l.session_id = $1 AND l.user_id = $2 AND l.date_logout IS NULL',
        [sessionId, user.id]
      );
      hasAccess = result.rowCount > 0;
    }

    if (!hasAccess) {
      return res.status(403).json({ error: 'Accès refusé à cette session' });
    }

    next();

  } catch (err) {
    console.error('Erreur vérification accès session:', err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
}

//gestion des fichiers

// Upload fichier - accessible que par enseignant (middleware auth et rôle)
app.post('/session/:sessionId/upload', authMiddleware, authorizeRole('enseignant'), upload.array('files'), (req, res) => {
  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ error: 'Aucun fichier reçu.' });
  }
  res.json({ message: `${req.files.length} fichier(s) uploadé(s)` });
});

// Liste fichiers - accessible par étudiant et enseignant si session active
app.get('/session/:sessionId/files', authMiddleware, authorizeSessionAccess, (req, res) => {
  const dir = path.join(__dirname, 'uploads', `session_${req.params.sessionId}`);
  fs.readdir(dir, (err, files) => {
    if (err) {
      if (err.code === 'ENOENT') return res.json([]); // pas de fichiers
      return res.status(500).json({ error: 'Erreur lecture fichiers' });
    }
    res.json(files);
  });
});

// Télécharger un fichier - accessible par étudiant et enseignant si session active
app.get('/session/:sessionId/files/:filename', authMiddleware, authorizeSessionAccess, (req, res) => {
  const filePath = path.join(__dirname, 'uploads', `session_${req.params.sessionId}`, req.params.filename);
  res.download(filePath, err => {
    if (err) res.status(404).send('Fichier introuvable');
  });
});




/*
// 1. CORRECTION : Ajout d'une route pour vérifier si une session est active
app.get('/check-session-active/:tokenQR', async (req, res) => {
  const { tokenQR } = req.params;
  
  try {
    // Vérifier que le token QR est valide et que la session est ouverte
    const sessionRes = await pool.query(
      "SELECT * FROM sessions WHERE token_qr = $1 AND statut = 'ouverte'",
      [tokenQR]
    );
    
    if (sessionRes.rowCount === 0) {
      return res.json({ 
        active: false, 
        message: 'Session non trouvée ou fermée' 
      });
    }
    
    // Vérifier que le token n'est pas expiré
    try {
      jwt.verify(tokenQR, SECRET_KEY);
      res.json({ 
        active: true, 
        sessionId: sessionRes.rows[0].id,
        message: 'Session active' 
      });
    } catch (jwtError) {
      // Token expiré mais session encore ouverte
      res.json({ 
        active: false, 
        message: 'Token de session expiré' 
      });
    }
    
  } catch (e) {
    console.error('Erreur vérification session active:', e);
    res.status(500).json({ 
      active: false, 
      error: 'Erreur serveur' 
    });
  }
});
*/



// CORRECTION PRINCIPALE : Route pour vérifier si une session est active (sans obligation de token JWT)
app.get('/check-session-active/:tokenQR', async (req, res) => {
  const { tokenQR } = req.params;
  
  try {
    console.log('[SERVER] Vérification session active pour token:', tokenQR);
    
    // 1. Vérifier que le token QR existe et que la session est ouverte
    const sessionRes = await pool.query(
      "SELECT * FROM sessions WHERE token_qr = $1 AND statut = 'ouverte'",
      [tokenQR]
    );
    
    if (sessionRes.rowCount === 0) {
      console.log('[SERVER] ❌ Session non trouvée ou fermée pour token:', tokenQR);
      return res.json({ 
        active: false, 
        message: 'Session non trouvée ou fermée' 
      });
    }
    
    const session = sessionRes.rows[0];
    console.log('[SERVER] ✅ Session trouvée, ID:', session.id);
    
    // 2. MODIFICATION IMPORTANTE : Vérifier si le token est techniquement valide MAIS permettre la connexion même s'il est expiré
    let tokenValid = false;
    let tokenMessage = '';
    
    try {
      const decoded = jwt.verify(tokenQR, SECRET_KEY);
      tokenValid = true;
      tokenMessage = 'Token valide';
      console.log('[SERVER] ✅ Token JWT valide');
    } catch (jwtError) {
      console.log('[SERVER] ⚠️ Token JWT expiré ou invalide:', jwtError.message);
      tokenValid = false;
      tokenMessage = 'Token expiré mais session active';
      
      // CORRECTION CRITIQUE : Ne pas bloquer si la session est encore ouverte
      // On permet l'accès tant que la session est marquée comme ouverte en base
    }
    
    // 3. DÉCISION FINALE : Session active si elle est ouverte en base, même avec token expiré
    const sessionActive = session.statut === 'ouverte';
    
    if (sessionActive) {
      console.log('[SERVER] ✅ Session confirmée active');
      res.json({ 
        active: true, 
        sessionId: session.id,
        tokenValid: tokenValid,
        message: tokenMessage,
        sessionStatus: session.statut,
        allowAccess: true  // NOUVEAU : Indique explicitement que l'accès est autorisé
      });
    } else {
      console.log('[SERVER] ❌ Session fermée');
      res.json({ 
        active: false, 
        message: 'Session fermée',
        sessionStatus: session.statut 
      });
    }
    
  } catch (e) {
    console.error('[SERVER] Erreur vérification session active:', e);
    res.status(500).json({ 
      active: false, 
      error: 'Erreur serveur',
      message: 'Impossible de vérifier le statut de la session'
    });
  }
});

// CORRECTION ADDITIONNELLE : Modifier le middleware authMiddleware pour être plus tolérant
function authMiddlewareOptional(req, res, next) {
  const authHeader = req.headers.authorization;
  
  if (!authHeader) {
    // CORRECTION : Permettre l'accès sans token pour certaines routes
    console.log('[SERVER] ⚠️ Pas de token, mais accès autorisé pour route optionnelle');
    req.user = null;
    return next();
  }

  const token = authHeader.split(' ')[1];
  jwt.verify(token, SECRET_KEY, (err, user) => {
    if (err) {
      console.log('[SERVER] ⚠️ Token invalide mais accès autorisé:', err.message);
      req.user = null;
      return next();
    }
    req.user = user;
    next();
  });
}



// 4. SURVEILLANCE PÉRIODIQUE DES CONNEXIONS
setInterval(() => {
  if (!global.activeConnections) return;
  
  const now = Date.now();
  const TIMEOUT = 60000; // 1 minute
  
  for (let [userId, connectionData] of global.activeConnections) {
    if (now - connectionData.lastPing > TIMEOUT) {
      console.log('[SERVER] Connexion expirée pour utilisateur:', userId);
      
      // Notifier les TV que l'utilisateur est déconnecté
      io.emit('user_connection_lost', {
        userId: userId,
        tokenQR: connectionData.tokenQR,
        reason: 'timeout',
        timestamp: new Date().toISOString()
      });
      
      // Retirer de la liste des connexions actives
      global.activeConnections.delete(userId);
    }
  }
}, 30000); // Vérifier toutes les 30 secondes

server.listen(3003, () => {
  console.log('[SERVER] Serveur API démarré sur le port 3003')
});
