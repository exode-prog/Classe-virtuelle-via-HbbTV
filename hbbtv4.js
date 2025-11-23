const express = require('express');
const { Pool } = require('pg');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
const https = require('https');
const socketIo = require('socket.io');
const bodyParser = require('body-parser');


const app = express();
const port = 3003;
/*
// Configuration de la base de données PostgreSQL
const pool = new Pool({
    user: 'postgres',
    host: '192.168.1.39',
    database: 'hbbtv4',
    password: 'passer',
    port: 5432,
});
*/



const options = {
    key: fs.readFileSync(path.join(__dirname, 'mes_certificats1', 'ma_cle-key.pem')),
    cert: fs.readFileSync(path.join(__dirname, 'mes_certificats1', 'mon_certificat.pem'))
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
  database: 'hbbtv4',
  password: 'passer',
  port: 5432,
});



// Middleware
app.use(express.json());
app.use(cors());
app.use(express.static('public'));
app.use('/uploads', express.static('uploads'));

// Configuration JWT
const JWT_SECRET = 'passer123';

// Configuration Multer pour les fichiers
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const uploadDir = `uploads/cours/${req.params.coursId}`;
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
        }
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const uniqueName = `${Date.now()}-${Math.round(Math.random() * 1E9)}-${file.originalname}`;
        cb(null, uniqueName);
    }
});

const upload = multer({ 
    storage,
    limits: { fileSize: 50 * 1024 * 1024 }, // 50MB max
    fileFilter: (req, file, cb) => {
        const allowedTypes = [
            'application/pdf',
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-powerpoint',
            'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            'text/plain',
            'image/jpeg',
            'image/png',
            'image/gif',
            'video/mp4',
            'video/avi',
            'video/mov'
        ];
        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Type de fichier non autorisé'), false);
        }
    }
});

// Middleware d'authentification
const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({ error: 'Token d\'accès requis' });
    }

    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) {
            return res.status(403).json({ error: 'Token invalide' });
        }
        req.user = user;
        next();
    });
};

// Middleware pour vérifier le rôle admin
const requireAdmin = (req, res, next) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Accès administrateur requis' });
    }
    next();
};

// Middleware pour vérifier le rôle enseignant ou admin
const requireTeacherOrAdmin = (req, res, next) => {
    if (req.user.role !== 'enseignant' && req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Accès enseignant ou administrateur requis' });
    }
    next();
};

// ============ ROUTES D'AUTHENTIFICATION ============

// Connexion utilisateur
app.post('/login', async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({ error: 'Email et mot de passe requis' });
        }

        // Rechercher l'utilisateur
        const result = await pool.query(
            'SELECT * FROM utilisateurs WHERE email = $1 AND actif = true',
            [email]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({ error: 'Identifiants invalides' });
        }

        const user = result.rows[0];

        // Vérifier le mot de passe
        const validPassword = await bcrypt.compare(password, user.mot_de_passe);
        if (!validPassword) {
            return res.status(401).json({ error: 'Identifiants invalides' });
        }

        // Mettre à jour la dernière connexion
        await pool.query(
            'UPDATE utilisateurs SET derniere_connexion = CURRENT_TIMESTAMP WHERE id = $1',
            [user.id]
        );

        // Générer le token JWT
        const token = jwt.sign(
            { 
                id: user.id, 
                email: user.email, 
                role: user.role,
                nom: user.nom,
                prenom: user.prenom 
            },
            JWT_SECRET,
            { expiresIn: '24h' }
        );

        res.json({
            token,
            user: {
                id: user.id,
                email: user.email,
                nom: user.nom,
                prenom: user.prenom,
                role: user.role
            }
        });

    } catch (error) {
        console.error('Erreur connexion:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// ============ ROUTES ADMIN ============

// Obtenir toutes les structures (cycles, niveaux, filières)
app.get('/api/admin/structures', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT 
                c.id,
                c.nom,
                c.description,
                json_agg(
                    json_build_object(
                        'id', n.id,
                        'nom', n.nom,
                        'description', n.description,
                        'filieres', COALESCE(nf.filieres, '[]'::json)
                    ) ORDER BY n.id
                ) FILTER (WHERE n.id IS NOT NULL) as niveaux
            FROM cycles c
            LEFT JOIN niveaux n ON c.id = n.cycle_id AND n.actif = true
            LEFT JOIN (
                SELECT 
                    f.niveau_id,
                    json_agg(
                        json_build_object(
                            'id', f.id,
                            'nom', f.nom,
                            'code_filiere', f.code_filiere,
                            'description', f.description
                        ) ORDER BY f.id
                    ) as filieres
                FROM filieres f
                WHERE f.actif = true
                GROUP BY f.niveau_id
            ) nf ON n.id = nf.niveau_id
            WHERE c.actif = true
            GROUP BY c.id, c.nom, c.description
            ORDER BY c.id
        `);

        res.json(result.rows);
    } catch (error) {
        console.error('Erreur récupération structures:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Créer un utilisateur (enseignant ou étudiant)
app.post('/api/admin/users', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { email, password, nom, prenom, role, telephone, filiere_id } = req.body;

        if (!email || !password || !nom || !prenom || !role) {
            return res.status(400).json({ error: 'Champs obligatoires manquants' });
        }

        // Vérifier si l'email existe déjà
        const existingUser = await pool.query(
            'SELECT id FROM utilisateurs WHERE email = $1',
            [email]
        );

        if (existingUser.rows.length > 0) {
            return res.status(400).json({ error: 'Cet email est déjà utilisé' });
        }

        // Hacher le mot de passe
        const hashedPassword = await bcrypt.hash(password, 10);

        // Commencer une transaction
        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            // Créer l'utilisateur
            const userResult = await client.query(
                `INSERT INTO utilisateurs (email, mot_de_passe, nom, prenom, role, telephone)
                 VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
                [email, hashedPassword, nom, prenom, role, telephone]
            );

            const newUser = userResult.rows[0];

            // Si c'est un étudiant, créer l'inscription
            if (role === 'etudiant' && filiere_id) {
                const currentYear = new Date().getFullYear();
                const anneeAcademique = `${currentYear}-${currentYear + 1}`;

                await client.query(
                    `INSERT INTO inscriptions (etudiant_id, filiere_id, annee_academique)
                     VALUES ($1, $2, $3)`,
                    [newUser.id, filiere_id, anneeAcademique]
                );
            }

            await client.query('COMMIT');

            res.json({
                message: 'Utilisateur créé avec succès',
                user: {
                    id: newUser.id,
                    email: newUser.email,
                    nom: newUser.nom,
                    prenom: newUser.prenom,
                    role: newUser.role
                }
            });

        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }

    } catch (error) {
        console.error('Erreur création utilisateur:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Obtenir tous les utilisateurs
app.get('/api/admin/users', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT u.id, u.email, u.nom, u.prenom, u.role, u.telephone, 
                   u.date_creation, u.derniere_connexion, u.actif,
                   CASE 
                       WHEN u.role = 'etudiant' THEN 
                           json_build_object(
                               'filiere', f.nom,
                               'niveau', n.nom,
                               'cycle', c.nom,
                               'annee_academique', i.annee_academique,
                               'statut', i.statut
                           )
                       ELSE null
                   END as info_etudiant
            FROM utilisateurs u
            LEFT JOIN inscriptions i ON u.id = i.etudiant_id AND u.role = 'etudiant'
            LEFT JOIN filieres f ON i.filiere_id = f.id
            LEFT JOIN niveaux n ON f.niveau_id = n.id
            LEFT JOIN cycles c ON n.cycle_id = c.id
            WHERE u.role != 'admin'
            ORDER BY u.role, u.nom, u.prenom
        `);

        res.json(result.rows);
    } catch (error) {
        console.error('Erreur récupération utilisateurs:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Modifier un utilisateur
app.put('/api/admin/users/:userId', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { userId } = req.params;
        const { nom, prenom, telephone, actif } = req.body;

        const result = await pool.query(
            `UPDATE utilisateurs SET nom = $1, prenom = $2, telephone = $3, actif = $4
             WHERE id = $5 AND role != 'admin' RETURNING *`,
            [nom, prenom, telephone, actif, userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Utilisateur non trouvé' });
        }

        res.json({ message: 'Utilisateur modifié avec succès', user: result.rows[0] });
    } catch (error) {
        console.error('Erreur modification utilisateur:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Supprimer un utilisateur
app.delete('/api/admin/users/:userId', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { userId } = req.params;

        const result = await pool.query(
            'DELETE FROM utilisateurs WHERE id = $1 AND role != \'admin\' RETURNING *',
            [userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Utilisateur non trouvé' });
        }

        res.json({ message: 'Utilisateur supprimé avec succès' });
    } catch (error) {
        console.error('Erreur suppression utilisateur:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Créer un cours
app.post('/api/admin/cours', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { filiere_id, enseignant_id, nom, description, code_cours, credit, volume_horaire } = req.body;

        if (!filiere_id || !nom || !code_cours) {
            return res.status(400).json({ error: 'Champs obligatoires manquants' });
        }

        // Vérifier si le code cours existe déjà
        const existingCours = await pool.query(
            'SELECT id FROM cours WHERE code_cours = $1',
            [code_cours]
        );

        if (existingCours.rows.length > 0) {
            return res.status(400).json({ error: 'Ce code cours existe déjà' });
        }

        const result = await pool.query(
            `INSERT INTO cours (filiere_id, enseignant_id, nom, description, code_cours, credit, volume_horaire)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
            [filiere_id, enseignant_id || null, nom, description, code_cours, credit || 3, volume_horaire]
        );

        // Créer le dossier pour les fichiers du cours
        const courseDir = `uploads/cours/${result.rows[0].id}`;
        if (!fs.existsSync(courseDir)) {
            fs.mkdirSync(courseDir, { recursive: true });
        }

        res.json({
            message: 'Cours créé avec succès',
            cours: result.rows[0]
        });

    } catch (error) {
        console.error('Erreur création cours:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Obtenir tous les cours
app.get('/api/admin/cours', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT * FROM vue_cours_complets ORDER BY cycle_nom, niveau_nom, filiere_nom, cours_nom
        `);

        res.json(result.rows);
    } catch (error) {
        console.error('Erreur récupération cours:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Modifier un cours
app.put('/api/admin/cours/:coursId', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { coursId } = req.params;
        const { nom, description, enseignant_id, credit, volume_horaire, actif } = req.body;

        const result = await pool.query(
            `UPDATE cours SET nom = $1, description = $2, enseignant_id = $3, 
             credit = $4, volume_horaire = $5, actif = $6
             WHERE id = $7 RETURNING *`,
            [nom, description, enseignant_id, credit, volume_horaire, actif, coursId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Cours non trouvé' });
        }

        res.json({ message: 'Cours modifié avec succès', cours: result.rows[0] });
    } catch (error) {
        console.error('Erreur modification cours:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Supprimer un cours
app.delete('/api/admin/cours/:coursId', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { coursId } = req.params;

        const result = await pool.query(
            'DELETE FROM cours WHERE id = $1 RETURNING *',
            [coursId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Cours non trouvé' });
        }

        res.json({ message: 'Cours supprimé avec succès' });
    } catch (error) {
        console.error('Erreur suppression cours:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Obtenir toutes les sessions
app.get('/api/admin/sessions', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT s.*, c.nom as cours_nom, c.code_cours,
                   f.nom as filiere_nom, n.nom as niveau_nom, cy.nom as cycle_nom,
                   u.nom as enseignant_nom, u.prenom as enseignant_prenom,
                   COUNT(p.id) as nb_participants
            FROM sessions_cours s
            JOIN cours c ON s.cours_id = c.id
            JOIN filieres f ON c.filiere_id = f.id
            JOIN niveaux n ON f.niveau_id = n.id
            JOIN cycles cy ON n.cycle_id = cy.id
            JOIN utilisateurs u ON s.enseignant_id = u.id
            LEFT JOIN presences p ON s.id = p.session_id
            GROUP BY s.id, c.nom, c.code_cours, f.nom, n.nom, cy.nom, u.nom, u.prenom
            ORDER BY s.date_debut DESC
        `);

        res.json(result.rows);
    } catch (error) {
        console.error('Erreur récupération sessions admin:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Obtenir les présences d'une session
app.get('/api/admin/sessions/:sessionId/presences', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { sessionId } = req.params;

        const result = await pool.query(`
            SELECT p.*, u.nom, u.prenom, u.email,
                   p.date_connexion, p.date_deconnexion, p.duree_connexion,
                   CASE 
                       WHEN p.duree_connexion IS NULL AND p.date_deconnexion IS NULL THEN 'En ligne'
                       WHEN p.duree_connexion > 0 THEN CONCAT(ROUND(p.duree_connexion), ' min')
                       ELSE 'Déconnecté'
                   END as duree_affichage
            FROM presences p
            JOIN utilisateurs u ON p.etudiant_id = u.id
            WHERE p.session_id = $1
            ORDER BY u.nom, u.prenom
        `, [sessionId]);

        res.json(result.rows);
    } catch (error) {
        console.error('Erreur récupération présences:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Obtenir les inscriptions
app.get('/api/admin/inscriptions', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT i.*, u.nom, u.prenom, u.email,
                   f.nom as filiere_nom, n.nom as niveau_nom, c.nom as cycle_nom,
                   f.code_filiere
            FROM inscriptions i
            JOIN utilisateurs u ON i.etudiant_id = u.id
            JOIN filieres f ON i.filiere_id = f.id
            JOIN niveaux n ON f.niveau_id = n.id
            JOIN cycles c ON n.cycle_id = c.id
            ORDER BY i.date_inscription DESC
        `);

        res.json(result.rows);
    } catch (error) {
        console.error('Erreur récupération inscriptions:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Modifier une inscription
app.put('/api/admin/inscriptions/:inscriptionId', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { inscriptionId } = req.params;
        const { statut } = req.body;

        const result = await pool.query(
            'UPDATE inscriptions SET statut = $1 WHERE id = $2 RETURNING *',
            [statut, inscriptionId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Inscription non trouvée' });
        }

        res.json({ message: 'Inscription modifiée avec succès', inscription: result.rows[0] });
    } catch (error) {
        console.error('Erreur modification inscription:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Obtenir les enseignants
app.get('/api/admin/enseignants', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, nom, prenom, email FROM utilisateurs 
             WHERE role = 'enseignant' AND actif = true 
             ORDER BY nom, prenom`
        );

        res.json(result.rows);
    } catch (error) {
        console.error('Erreur récupération enseignants:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Obtenir les statistiques
app.get('/api/admin/stats', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const stats = await pool.query(`
            SELECT 
                (SELECT COUNT(*) FROM utilisateurs WHERE role = 'etudiant' AND actif = true) as total_etudiants,
                (SELECT COUNT(*) FROM utilisateurs WHERE role = 'enseignant' AND actif = true) as total_enseignants,
                (SELECT COUNT(*) FROM cours WHERE actif = true) as total_cours,
                (SELECT COUNT(*) FROM sessions_cours WHERE statut = 'active') as sessions_actives,
                (SELECT COUNT(*) FROM filieres WHERE actif = true) as total_filieres,
                (SELECT COUNT(*) FROM inscriptions WHERE statut = 'actif') as total_inscriptions,
                (SELECT COUNT(*) FROM sessions_cours WHERE DATE(date_debut) = CURRENT_DATE) as sessions_aujourdhui
        `);

        res.json(stats.rows[0]);
    } catch (error) {
        console.error('Erreur récupération statistiques:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// ============ ROUTES ENSEIGNANT ============

// Obtenir les cours d'un enseignant
app.get('/api/enseignant/cours', authenticateToken, requireTeacherOrAdmin, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT c.*, f.nom as filiere_nom, n.nom as niveau_nom, cy.nom as cycle_nom,
                   COUNT(DISTINCT i.etudiant_id) as nb_etudiants_inscrits,
                   COUNT(DISTINCT s.id) as nb_sessions_totales,
                   COUNT(DISTINCT CASE WHEN s.statut = 'active' THEN s.id END) as nb_sessions_actives
            FROM cours c
            JOIN filieres f ON c.filiere_id = f.id
            JOIN niveaux n ON f.niveau_id = n.id
            JOIN cycles cy ON n.cycle_id = cy.id
            LEFT JOIN inscriptions i ON f.id = i.filiere_id AND i.statut = 'actif'
            LEFT JOIN sessions_cours s ON c.id = s.cours_id
            WHERE (c.enseignant_id = $1 OR $2 = 'admin') AND c.actif = true
            GROUP BY c.id, f.nom, n.nom, cy.nom
            ORDER BY cy.nom, n.nom, f.nom, c.nom
        `, [req.user.id, req.user.role]);

        res.json(result.rows);
    } catch (error) {
        console.error('Erreur récupération cours enseignant:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Démarrer une session de cours
app.post('/api/enseignant/session/start', authenticateToken, requireTeacherOrAdmin, async (req, res) => {
    try {
        const { cours_id, nom_session, type_session } = req.body;

        if (!cours_id || !nom_session) {
            return res.status(400).json({ error: 'ID du cours et nom de session requis' });
        }

        // Vérifier que l'enseignant peut démarrer ce cours
        const coursCheck = await pool.query(
            'SELECT * FROM cours WHERE id = $1 AND (enseignant_id = $2 OR $3 = \'admin\')',
            [cours_id, req.user.id, req.user.role]
        );

        if (coursCheck.rows.length === 0) {
            return res.status(403).json({ error: 'Accès non autorisé à ce cours' });
        }

        // Terminer les sessions actives de ce cours
        await pool.query(
            'UPDATE sessions_cours SET statut = \'terminee\', date_fin = CURRENT_TIMESTAMP WHERE cours_id = $1 AND statut = \'active\'',
            [cours_id]
        );

        // Générer un token QR unique
        const tokenQR = uuidv4();

        // Créer la session
        const result = await pool.query(
            `INSERT INTO sessions_cours (cours_id, enseignant_id, nom_session, token_qr, type_session)
             VALUES ($1, $2, $3, $4, $5) RETURNING *`,
            [cours_id, req.user.id, nom_session, tokenQR, type_session || 'cours']
        );

        res.json({
            message: 'Session démarrée avec succès',
            session: result.rows[0]
        });

    } catch (error) {
        console.error('Erreur démarrage session:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Terminer une session
app.post('/api/enseignant/session/:sessionId/end', authenticateToken, requireTeacherOrAdmin, async (req, res) => {
    try {
        const { sessionId } = req.params;

        // Vérifier que l'enseignant peut terminer cette session
        const sessionCheck = await pool.query(
            'SELECT * FROM sessions_cours WHERE id = $1 AND (enseignant_id = $2 OR $3 = \'admin\')',
            [sessionId, req.user.id, req.user.role]
        );

        if (sessionCheck.rows.length === 0) {
            return res.status(403).json({ error: 'Accès non autorisé à cette session' });
        }

        // Terminer la session et mettre à jour les présences
        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            // Mettre à jour la session
            await client.query(
                `UPDATE sessions_cours SET statut = 'terminee', date_fin = CURRENT_TIMESTAMP 
                 WHERE id = $1`,
                [sessionId]
            );

            // Mettre à jour les présences (calculer la durée pour ceux encore connectés)
            await client.query(
                `UPDATE presences SET 
                 date_deconnexion = CASE WHEN date_deconnexion IS NULL THEN CURRENT_TIMESTAMP ELSE date_deconnexion END,
                 duree_connexion = EXTRACT(EPOCH FROM (
                     CASE WHEN date_deconnexion IS NULL THEN CURRENT_TIMESTAMP ELSE date_deconnexion END - date_connexion
                 )) / 60
                 WHERE session_id = $1`,
                [sessionId]
            );

            await client.query('COMMIT');

            res.json({ message: 'Session terminée avec succès' });

        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }

    } catch (error) {
        console.error('Erreur fin de session:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Obtenir les sessions d'un enseignant
app.get('/api/enseignant/sessions', authenticateToken, requireTeacherOrAdmin, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT s.*, c.nom as cours_nom, c.code_cours,
                   f.nom as filiere_nom, n.nom as niveau_nom, cy.nom as cycle_nom,
                   COUNT(p.id) as nb_participants
            FROM sessions_cours s
            JOIN cours c ON s.cours_id = c.id
            JOIN filieres f ON c.filiere_id = f.id
            JOIN niveaux n ON f.niveau_id = n.id
            JOIN cycles cy ON n.cycle_id = cy.id
            LEFT JOIN presences p ON s.id = p.session_id
            WHERE s.enseignant_id = $1 OR $2 = 'admin'
            GROUP BY s.id, c.nom, c.code_cours, f.nom, n.nom, cy.nom
            ORDER BY s.date_debut DESC
        `, [req.user.id, req.user.role]);

        res.json(result.rows);
    } catch (error) {
        console.error('Erreur récupération sessions:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Upload fichier cours
app.post('/api/cours/:coursId/upload', authenticateToken, requireTeacherOrAdmin, upload.single('file'), async (req, res) => {
    try {
        const { coursId } = req.params;
        const file = req.file;

        if (!file) {
            return res.status(400).json({ error: 'Aucun fichier fourni' });
        }

        // Vérifier l'accès au cours
        const coursCheck = await pool.query(
            'SELECT * FROM cours WHERE id = $1 AND (enseignant_id = $2 OR $3 = \'admin\')',
            [coursId, req.user.id, req.user.role]
        );

        if (coursCheck.rows.length === 0) {
            // Supprimer le fichier uploadé
            fs.unlinkSync(file.path);
            return res.status(403).json({ error: 'Accès non autorisé à ce cours' });
        }

        // Enregistrer dans la base de données
        const result = await pool.query(
            `INSERT INTO fichiers_cours (cours_id, nom_fichier, chemin_fichier, taille_fichier, type_mime, uploade_par)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
            [coursId, file.originalname, file.path, file.size, file.mimetype, req.user.id]
        );

        res.json({
            message: 'Fichier uploadé avec succès',
            fichier: result.rows[0]
        });

    } catch (error) {
        console.error('Erreur upload fichier:', error);
        if (req.file) {
            fs.unlinkSync(req.file.path);
        }
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Supprimer un fichier
app.delete('/api/cours/:coursId/files/:fileId', authenticateToken, requireTeacherOrAdmin, async (req, res) => {
    try {
        const { coursId, fileId } = req.params;

        // Vérifier l'accès au cours
        const coursCheck = await pool.query(
            'SELECT * FROM cours WHERE id = $1 AND (enseignant_id = $2 OR $3 = \'admin\')',
            [coursId, req.user.id, req.user.role]
        );

        if (coursCheck.rows.length === 0) {
            return res.status(403).json({ error: 'Accès non autorisé à ce cours' });
        }

        // Obtenir le fichier et le supprimer
        const fileResult = await pool.query(
            'SELECT * FROM fichiers_cours WHERE id = $1 AND cours_id = $2',
            [fileId, coursId]
        );

        if (fileResult.rows.length === 0) {
            return res.status(404).json({ error: 'Fichier non trouvé' });
        }

        const file = fileResult.rows[0];

        // Supprimer le fichier physique
        if (fs.existsSync(file.chemin_fichier)) {
            fs.unlinkSync(file.chemin_fichier);
        }

        // Supprimer de la base de données
        await pool.query(
            'DELETE FROM fichiers_cours WHERE id = $1',
            [fileId]
        );

        res.json({ message: 'Fichier supprimé avec succès' });

    } catch (error) {
        console.error('Erreur suppression fichier:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Obtenir les fichiers d'un cours
app.get('/api/cours/:coursId/files', authenticateToken, async (req, res) => {
    try {
        const { coursId } = req.params;

        // Vérifier l'accès (enseignant du cours, admin, ou étudiant inscrit)
        let hasAccess = false;
        
        if (req.user.role === 'admin') {
            hasAccess = true;
        } else if (req.user.role === 'enseignant') {
            const coursCheck = await pool.query(
                'SELECT id FROM cours WHERE id = $1 AND enseignant_id = $2',
                [coursId, req.user.id]
            );
            hasAccess = coursCheck.rows.length > 0;
        } else if (req.user.role === 'etudiant') {
            const accessCheck = await pool.query(
                `SELECT c.id FROM cours c
                 JOIN filieres f ON c.filiere_id = f.id
                 JOIN inscriptions i ON f.id = i.filiere_id
                 WHERE c.id = $1 AND i.etudiant_id = $2 AND i.statut = 'actif'`,
                [coursId, req.user.id]
            );
            hasAccess = accessCheck.rows.length > 0;
        }

        if (!hasAccess) {
            return res.status(403).json({ error: 'Accès non autorisé à ce cours' });
        }

        const result = await pool.query(`
            SELECT f.*, u.nom as uploade_par_nom, u.prenom as uploade_par_prenom
            FROM fichiers_cours f
            LEFT JOIN utilisateurs u ON f.uploade_par = u.id
            WHERE f.cours_id = $1 AND f.actif = true
            ORDER BY f.date_upload DESC
        `, [coursId]);

        res.json(result.rows);

    } catch (error) {
        console.error('Erreur récupération fichiers:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Télécharger un fichier
app.get('/api/cours/:coursId/files/:fileId/download', authenticateToken, async (req, res) => {
    try {
        const { coursId, fileId } = req.params;

        // Vérifier l'accès et obtenir le fichier
        const result = await pool.query(
            'SELECT * FROM fichiers_cours WHERE id = $1 AND cours_id = $2 AND actif = true',
            [fileId, coursId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Fichier non trouvé' });
        }

        const file = result.rows[0];

        // Vérifier que le fichier existe physiquement
        if (!fs.existsSync(file.chemin_fichier)) {
            return res.status(404).json({ error: 'Fichier physique non trouvé' });
        }

        // Télécharger le fichier
        res.download(file.chemin_fichier, file.nom_fichier);

    } catch (error) {
        console.error('Erreur téléchargement fichier:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// ============ ROUTES ÉTUDIANT ============

// Connexion étudiant avec token QR
app.post('/api/etudiant/join-session', authenticateToken, async (req, res) => {
    try {
        const { tokenQR } = req.body;

        if (!tokenQR) {
            return res.status(400).json({ error: 'Token QR requis' });
        }

        if (req.user.role !== 'etudiant') {
            return res.status(403).json({ error: 'Accès étudiant requis' });
        }

        // Vérifier si la session existe et est active
        const sessionResult = await pool.query(`
            SELECT s.*, c.nom as cours_nom, c.code_cours,
                   f.nom as filiere_nom, n.nom as niveau_nom, cy.nom as cycle_nom
            FROM sessions_cours s
            JOIN cours c ON s.cours_id = c.id
            JOIN filieres f ON c.filiere_id = f.id
            JOIN niveaux n ON f.niveau_id = n.id
            JOIN cycles cy ON n.cycle_id = cy.id
            WHERE s.token_qr = $1 AND s.statut = 'active'
        `, [tokenQR]);

        if (sessionResult.rows.length === 0) {
            return res.status(404).json({ error: 'Session non trouvée ou inactive' });
        }

        const session = sessionResult.rows[0];

        // Vérifier si l'étudiant est inscrit dans la filière du cours
        const accessCheck = await pool.query(`
            SELECT i.id FROM inscriptions i
            JOIN filieres f ON i.filiere_id = f.id
            JOIN cours c ON c.filiere_id = f.id
            WHERE i.etudiant_id = $1 AND c.id = $2 AND i.statut = 'actif'
        `, [req.user.id, session.cours_id]);

        if (accessCheck.rows.length === 0) {
            return res.status(403).json({ 
                error: 'Vous n\'êtes pas autorisé à rejoindre cette session' 
            });
        }

        // Enregistrer la présence
        await pool.query(`
            INSERT INTO presences (session_id, etudiant_id, date_connexion)
            VALUES ($1, $2, CURRENT_TIMESTAMP)
            ON CONFLICT (session_id, etudiant_id) DO UPDATE SET
            date_connexion = CURRENT_TIMESTAMP,
            date_deconnexion = NULL,
            duree_connexion = NULL
        `, [session.id, req.user.id]);

        res.json({
            message: 'Connexion à la session réussie',
            session: session
        });

    } catch (error) {
        console.error('Erreur connexion session étudiant:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Déconnexion étudiant d'une session
app.post('/api/etudiant/leave-session/:sessionId', authenticateToken, async (req, res) => {
    try {
        const { sessionId } = req.params;

        if (req.user.role !== 'etudiant') {
            return res.status(403).json({ error: 'Accès étudiant requis' });
        }

        // Mettre à jour la déconnexion
        await pool.query(`
            UPDATE presences SET 
            date_deconnexion = CURRENT_TIMESTAMP,
            duree_connexion = EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - date_connexion)) / 60
            WHERE session_id = $1 AND etudiant_id = $2 AND date_deconnexion IS NULL
        `, [sessionId, req.user.id]);

        res.json({ message: 'Déconnexion enregistrée' });

    } catch (error) {
        console.error('Erreur déconnexion session étudiant:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Obtenir les cours accessibles à un étudiant
app.get('/api/etudiant/cours', authenticateToken, async (req, res) => {
    try {
        if (req.user.role !== 'etudiant') {
            return res.status(403).json({ error: 'Accès étudiant requis' });
        }

        const result = await pool.query(`
            SELECT c.*, f.nom as filiere_nom, n.nom as niveau_nom, cy.nom as cycle_nom,
                   u.nom as enseignant_nom, u.prenom as enseignant_prenom,
                   COUNT(fc.id) as nb_fichiers
            FROM cours c
            JOIN filieres f ON c.filiere_id = f.id
            JOIN niveaux n ON f.niveau_id = n.id
            JOIN cycles cy ON n.cycle_id = cy.id
            JOIN inscriptions i ON f.id = i.filiere_id
            LEFT JOIN utilisateurs u ON c.enseignant_id = u.id
            LEFT JOIN fichiers_cours fc ON c.id = fc.cours_id AND fc.actif = true
            WHERE i.etudiant_id = $1 AND i.statut = 'actif' AND c.actif = true
            GROUP BY c.id, f.nom, n.nom, cy.nom, u.nom, u.prenom
            ORDER BY cy.nom, n.nom, f.nom, c.nom
        `, [req.user.id]);

        res.json(result.rows);

    } catch (error) {
        console.error('Erreur récupération cours étudiant:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// ============ ROUTES GÉNÉRALES ============

// Obtenir les informations d'une session (pour les participants)
app.get('/api/session/:sessionId/info', authenticateToken, async (req, res) => {
    try {
        const { sessionId } = req.params;

        const result = await pool.query(`
            SELECT s.*, c.nom as cours_nom, c.code_cours,
                   f.nom as filiere_nom, n.nom as niveau_nom, cy.nom as cycle_nom,
                   u.nom as enseignant_nom, u.prenom as enseignant_prenom
            FROM sessions_cours s
            JOIN cours c ON s.cours_id = c.id
            JOIN filieres f ON c.filiere_id = f.id
            JOIN niveaux n ON f.niveau_id = n.id
            JOIN cycles cy ON n.cycle_id = cy.id
            JOIN utilisateurs u ON s.enseignant_id = u.id
            WHERE s.id = $1
        `, [sessionId]);

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Session non trouvée' });
        }

        res.json(result.rows[0]);

    } catch (error) {
        console.error('Erreur récupération info session:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Obtenir les participants d'une session
app.get('/api/session/:sessionId/participants', authenticateToken, async (req, res) => {
    try {
        const { sessionId } = req.params;

        const result = await pool.query(`
            SELECT p.*, u.nom, u.prenom, u.email,
                   p.date_connexion, p.date_deconnexion, p.duree_connexion,
                   CASE 
                       WHEN p.date_deconnexion IS NULL AND s.statut = 'active' THEN 'En ligne'
                       WHEN p.duree_connexion IS NOT NULL THEN CONCAT(ROUND(p.duree_connexion), ' min')
                       ELSE 'Déconnecté'
                   END as statut_connexion
            FROM presences p
            JOIN utilisateurs u ON p.etudiant_id = u.id
            JOIN sessions_cours s ON p.session_id = s.id
            WHERE p.session_id = $1
            ORDER BY u.nom, u.prenom
        `, [sessionId]);

        res.json(result.rows);

    } catch (error) {
        console.error('Erreur récupération participants:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Route de test
app.get('/api/test', (req, res) => {
    res.json({ 
        message: 'Serveur fonctionne correctement',
        timestamp: new Date().toISOString()
    });
});

// Servir les pages HTML
app.get('/', (req, res) => {
    res.redirect('/admin-login.html');
});

app.get('/admin-login.html', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin-login.html'));
});

app.get('/prof-login.html', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'prof-login.html'));
});

app.get('/etudiant-login.html', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'etudiant-login.html'));
});

// Démarrer le serveur
app.listen(port, () => {
    console.log(`Serveur démarré sur le port ${port}`);
    console.log(`Interface admin: http://localhost:${port}/admin-login.html`);
    console.log(`Interface enseignant: http://localhost:${port}/prof-login.html`);
    console.log(`Interface étudiant: http://localhost:${port}/etudiant-login.html`);
});

// Gestion des erreurs globales
process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception thrown:', error);
    process.exit(1);
});
