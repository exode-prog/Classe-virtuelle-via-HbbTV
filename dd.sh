#!/bin/bash

# Script de diagnostic pour identifier les erreurs de syntaxe JavaScript
echo "=== DIAGNOSTIC SYNTAXE JAVASCRIPT ==="
echo "Fichier: server_vend2.js"
echo ""

# Vérifier les accolades
echo "1. VÉRIFICATION DES ACCOLADES { }"
echo "Nombre d'accolades ouvrantes: $(grep -o '{' server_vend2.js | wc -l)"
echo "Nombre d'accolades fermantes: $(grep -o '}' server_vend2.js | wc -l)"
echo ""

# Vérifier les parenthèses
echo "2. VÉRIFICATION DES PARENTHÈSES ( )"
echo "Nombre de parenthèses ouvrantes: $(grep -o '(' server_vend2.js | wc -l)"
echo "Nombre de parenthèses fermantes: $(grep -o ')' server_vend2.js | wc -l)"
echo ""

# Vérifier les crochets
echo "3. VÉRIFICATION DES CROCHETS [ ]"
echo "Nombre de crochets ouvrants: $(grep -o '\[' server_vend2.js | wc -l)"
echo "Nombre de crochets fermants: $(grep -o '\]' server_vend2.js | wc -l)"
echo ""

# Afficher les dernières lignes
echo "4. DERNIÈRES LIGNES DU FICHIER:"
echo "--- Ligne 2945 à fin ---"
tail -n +2945 server_vend2.js | head -20
echo ""

# Vérifier Node.js
echo "5. VÉRIFICATION DÉTAILLÉE NODE.JS:"
node --check server_vend2.js 2>&1 || true
echo ""

# Compter les lignes
echo "6. INFORMATIONS FICHIER:"
echo "Nombre total de lignes: $(wc -l < server_vend2.js)"
echo "Taille du fichier: $(du -h server_vend2.js)"
echo ""

echo "=== FIN DIAGNOSTIC ==="
