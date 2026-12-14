// Types for the parts of the ammo.js (Bullet physics) API the physics worker uses.
// The methods mirror Bullet's C++ API through Emscripten's WebIDL bindings.
declare namespace Ammo {
	class btVector3 {
		constructor(x?: number, y?: number, z?: number)
		x(): number
		y(): number
		z(): number
		setValue(x: number, y: number, z: number): void
		length(): number
		dot(v: btVector3): number
	}

	class btQuaternion {
		constructor(x: number, y: number, z: number, w: number)
		x(): number
		y(): number
		z(): number
		w(): number
	}

	class btTransform {
		constructor()
		setIdentity(): void
		setOrigin(origin: btVector3): void
		setRotation(rotation: btQuaternion): void
		getOrigin(): btVector3
		getRotation(): btQuaternion
	}

	class btMotionState {
		getWorldTransform(worldTrans: btTransform): void
	}

	class btDefaultMotionState extends btMotionState {
		constructor(startTrans?: btTransform)
	}

	abstract class btCollisionShape {
		setLocalScaling(scaling: btVector3): void
		calculateLocalInertia(mass: number, inertia: btVector3): void
	}

	class btConvexHullShape extends btCollisionShape {
		constructor()
		addPoint(point: btVector3, recalculateLocalAABB?: boolean): void
	}

	class btBoxShape extends btCollisionShape {
		constructor(boxHalfExtents: btVector3)
	}

	class btRigidBodyConstructionInfo {
		constructor(mass: number, motionState: btMotionState, collisionShape: btCollisionShape, localInertia?: btVector3)
	}

	abstract class btCollisionObject {
		setActivationState(newState: number): void
		forceActivationState(newState: number): void
		setCollisionFlags(flags: number): void
		setFriction(friction: number): void
		setRestitution(restitution: number): void
	}

	class btRigidBody extends btCollisionObject {
		constructor(constructionInfo: btRigidBodyConstructionInfo)
		setDamping(linearDamping: number, angularDamping: number): void
		setLinearVelocity(linVel: btVector3): void
		setAngularVelocity(angVel: btVector3): void
		getLinearVelocity(): btVector3
		getAngularVelocity(): btVector3
		applyImpulse(impulse: btVector3, relPos: btVector3): void
		setMassProps(mass: number, inertia?: btVector3): void
		getMotionState(): btMotionState | null
	}

	class btDefaultCollisionConfiguration {
		constructor()
	}

	class btDbvtBroadphase {
		constructor()
	}

	class btSequentialImpulseConstraintSolver {
		constructor()
	}

	class btManifoldPoint {
		getDistance(): number
		get_m_normalWorldOnB(): btVector3
	}

	abstract class btPersistentManifold {
		getBody0(): btCollisionObject
		getBody1(): btCollisionObject
		getNumContacts(): number
		getContactPoint(index: number): btManifoldPoint
	}

	class btCollisionDispatcher {
		constructor(collisionConfiguration: btDefaultCollisionConfiguration)
		getNumManifolds(): number
		getManifoldByIndexInternal(index: number): btPersistentManifold
	}

	class btDiscreteDynamicsWorld {
		constructor(
			dispatcher: btCollisionDispatcher,
			pairCache: btDbvtBroadphase,
			constraintSolver: btSequentialImpulseConstraintSolver,
			collisionConfiguration: btDefaultCollisionConfiguration
		)
		setGravity(gravity: btVector3): void
		addRigidBody(body: btRigidBody): void
		removeRigidBody(body: btRigidBody): void
		stepSimulation(timeStep: number, maxSubSteps?: number, fixedTimeStep?: number): number
		getDispatcher(): btCollisionDispatcher
	}

	// returns the JS object already wrapping the same pointer, so custom properties set on it are kept
	function castObject<T>(object: object, type: abstract new (...args: never[]) => T): T
}

interface AmmoModuleOptions {
	locateFile?: (path: string, scriptDirectory: string) => string
}

// must be called with `new` - the Emscripten code assigns the module to `this`
declare const AmmoFactory: new (options?: AmmoModuleOptions) => Promise<typeof Ammo>

export default AmmoFactory
export type { Ammo }
