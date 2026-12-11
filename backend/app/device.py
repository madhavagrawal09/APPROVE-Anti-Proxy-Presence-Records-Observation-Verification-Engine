"""P-256 public keys (X9.62 uncompressed points) and DER ECDSA signatures."""
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec


def public_key(encoded: str):
    return ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), bytes.fromhex(encoded))


def valid_signature(encoded_key: str, challenge: str, signature: str) -> bool:
    try:
        public_key(encoded_key).verify(bytes.fromhex(signature), challenge.encode("ascii"), ec.ECDSA(hashes.SHA256()))
    except (InvalidSignature, ValueError):
        return False
    return True
